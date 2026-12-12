const prisma = require('../config/db');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const createError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const assertValidUuid = (id, label = 'Resource') => {
  if (!id || !UUID_REGEX.test(String(id))) {
    throw createError(`${label} not found`, 404);
  }
};

const sanitizeText = (input = '') =>
  String(input)
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/on\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '')
    .trim();

const normalizeAssessmentType = (rawType) => {
  const value = String(rawType || 'quiz').trim().toLowerCase();
  if (value === 'file_upload' || value === 'assignment' || value === 'file') {
    return 'file_upload';
  }
  return 'quiz';
};

const parseOptionalNumber = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isNaN(num) ? null : num;
};

const parseOptionalDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw createError('Invalid due_at date format', 400);
  }
  return d;
};

exports.listCourseAssessments = async (courseId) => {
  assertValidUuid(courseId, 'Course');

  const course = await prisma.courses.findFirst({
    where: { id: courseId, isDeleted: false }
  });
  if (!course) throw createError('Course not found', 404);

  return prisma.assessments.findMany({
    where: { course_id: courseId, isDeleted: false },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      course_id: true,
      lesson_id: true,
      type: true,
      title: true,
      description: true,
      time_limit_minutes: true,
      due_at: true,
      max_attempts: true,
      pass_score: true,
      createdAt: true,
      _count: {
        select: {
          questions: { where: { isDeleted: false } },
          submissions: { where: { isDeleted: false } }
        }
      }
    }
  });
};

exports.createCourseAssessment = async (courseId, user, payload = {}) => {
  assertValidUuid(courseId, 'Course');

  const course = await prisma.courses.findFirst({
    where: { id: courseId, isDeleted: false }
  });
  if (!course) throw createError('Course not found', 404);

  if (user.role !== 'admin' && course.instructor_id !== user.id) {
    throw createError('Forbidden: You do not own this course', 403);
  }

  const title = sanitizeText(payload.title || '');
  const type = normalizeAssessmentType(payload.type);
  if (!title) throw createError('Assessment title is required', 400);

  const rawLessonId = payload.lesson_id || payload.lessonId || null;
  let lessonId = null;
  if (rawLessonId) {
    assertValidUuid(rawLessonId, 'Lesson');
    const lesson = await prisma.lessons.findFirst({
      where: {
        id: rawLessonId,
        isDeleted: false,
        chapter: { course_id: courseId, isDeleted: false }
      }
    });
    if (!lesson) throw createError('Lesson not found in this course', 404);
    lessonId = lesson.id;
  }

  const timeLimitMinutes = parseOptionalNumber(
    payload.time_limit_minutes !== undefined ? payload.time_limit_minutes : payload.timeLimitMinutes
  );
  if (timeLimitMinutes !== null && timeLimitMinutes <= 0) {
    throw createError('time_limit_minutes must be greater than 0', 400);
  }

  const maxAttempts = parseOptionalNumber(
    payload.max_attempts !== undefined ? payload.max_attempts : payload.maxAttempts
  );
  const resolvedMaxAttempts = maxAttempts && maxAttempts > 0 ? Math.floor(maxAttempts) : 1;

  const passScore = parseOptionalNumber(
    payload.pass_score !== undefined ? payload.pass_score : payload.passScore
  );
  const resolvedPassScore = passScore !== null ? Math.min(100, Math.max(0, passScore)) : 50;

  const dueAt = parseOptionalDate(payload.due_at || payload.dueAt);
  const questionsInput = type === 'quiz' && Array.isArray(payload.questions) ? payload.questions : [];

  const created = await prisma.$transaction(async (tx) => {
    const createdAssessment = await tx.assessments.create({
      data: {
        course_id: courseId,
        lesson_id: lessonId,
        type,
        title,
        description: payload.description ? sanitizeText(payload.description) : null,
        time_limit_minutes: timeLimitMinutes,
        due_at: dueAt,
        max_attempts: resolvedMaxAttempts,
        pass_score: resolvedPassScore
      }
    });

    for (let i = 0; i < questionsInput.length; i += 1) {
      const q = questionsInput[i];
      const qContent = sanitizeText(q?.content || '');
      if (!qContent) continue;

      const createdQuestion = await tx.questions.create({
        data: {
          assessment_id: createdAssessment.id,
          content: qContent,
          points: Number(q.points) > 0 ? Number(q.points) : 10,
          position: q.position !== undefined ? Number(q.position) : i + 1
        }
      });

      const answersInput = Array.isArray(q.answers) ? q.answers : [];
      for (let j = 0; j < answersInput.length; j += 1) {
        const a = answersInput[j];
        const aContent = sanitizeText(a?.content || '');
        if (!aContent) continue;

        await tx.answers.create({
          data: {
            question_id: createdQuestion.id,
            content: aContent,
            is_correct: Boolean(a.is_correct ?? a.isCorrect),
            position: a.position !== undefined ? Number(a.position) : j + 1
          }
        });
      }
    }

    return tx.assessments.findUnique({
      where: { id: createdAssessment.id },
      include: {
        questions: {
          where: { isDeleted: false },
          orderBy: { position: 'asc' },
          include: {
            answers: {
              where: { isDeleted: false },
              orderBy: { position: 'asc' }
            }
          }
        }
      }
    });
  });

  // Notify enrolled learners about the newly published assessment (non-blocking)
  try {
    const enrolled = await prisma.enrollments.findMany({
      where: {
        course_id: courseId,
        status: { in: ['enrolled', 'completed'] },
        isDeleted: false
      },
      select: { user_id: true }
    });

    if (enrolled.length > 0) {
      await prisma.notifications.createMany({
        data: enrolled.map((e) => ({
          user_id: e.user_id,
          type: 'new_content',
          message: `New ${type === 'quiz' ? 'quiz' : 'assignment'} "${title}" has been added to "${course.title}".`,
          link: `/assessments/${created.id}`,
          is_read: false
        }))
      });
    }
  } catch (_e) {
    // Non-blocking notification failure
  }

  return created;
};

exports.listAssessmentSubmissions = async (assessmentId, user, query = {}) => {
  assertValidUuid(assessmentId, 'Assessment');

  const assessment = await prisma.assessments.findFirst({
    where: { id: assessmentId, isDeleted: false },
    include: { course: true }
  });
  if (!assessment) throw createError('Assessment not found', 404);

  if (user.role !== 'admin' && assessment.course.instructor_id !== user.id) {
    throw createError('Forbidden: Only the course instructor can view class submissions', 403);
  }

  const where = {
    assessment_id: assessmentId,
    isDeleted: false
  };

  if (query.status === 'ungraded') {
    where.score = null;
  } else if (query.status === 'graded') {
    where.score = { not: null };
  }

  const submissions = await prisma.submissions.findMany({
    where,
    orderBy: { submitted_at: 'desc' }
  });

  const userIds = [...new Set(submissions.map((s) => s.user_id).filter(Boolean))];
  const users = await prisma.users.findMany({
    where: { id: { in: userIds } },
    select: { id: true, email: true, full_name: true, avatar_url: true }
  });
  const userMap = new Map(
    users.map((u) => [u.id, { ...u, fullName: u.full_name }])
  );

  return submissions.map((s) => ({
    ...s,
    selected_answers: s.answers_data,
    score: s.score !== null && s.score !== undefined ? Number(s.score) : null,
    student: userMap.get(s.user_id) || null
  }));
};

exports.getCourseReviews = async (courseId) => {
  assertValidUuid(courseId, 'Course');

  const reviews = await prisma.reviews.findMany({
    where: { course_id: courseId, isDeleted: false },
    orderBy: { createdAt: 'desc' }
  });

  const userIds = [...new Set(reviews.map((r) => r.user_id).filter(Boolean))];
  const users = await prisma.users.findMany({
    where: { id: { in: userIds } },
    select: { id: true, email: true, full_name: true, avatar_url: true }
  });
  const userMap = new Map(users.map((u) => [u.id, { ...u, fullName: u.full_name }]));

  return reviews.map((r) => ({
    ...r,
    user: userMap.get(r.user_id) || null
  }));
};

exports.upsertCourseReview = async (courseId, userId, payload = {}) => {
  assertValidUuid(courseId, 'Course');

  const rating = Number(payload.rating);
  const comment = sanitizeText(payload.comment || '');

  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw createError('Rating must be an integer between 1 and 5', 400);
  }

  const enrollment = await prisma.enrollments.findFirst({
    where: { user_id: userId, course_id: courseId, isDeleted: false }
  });
  if (!enrollment) {
    throw createError('Forbidden: You must be enrolled in this course to leave a review', 403);
  }

  const existing = await prisma.reviews.findFirst({
    where: { course_id: courseId, user_id: userId }
  });

  if (existing) {
    return prisma.reviews.update({
      where: { id: existing.id },
      data: { rating, comment, isDeleted: false, deletedAt: null, deletedBy: null }
    });
  }

  return prisma.reviews.create({
    data: {
      course_id: courseId,
      user_id: userId,
      rating,
      comment
    }
  });
};