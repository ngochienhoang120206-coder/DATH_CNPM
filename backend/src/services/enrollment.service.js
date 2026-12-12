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

const enrollmentService = {
  async enrollCourse(userId, courseId) {
    assertValidUuid(courseId, 'Course');

    const course = await prisma.courses.findFirst({
      where: { id: courseId, isDeleted: false }
    });
    if (!course) {
      throw createError('Course not found', 404);
    }

    if (!course.is_published && course.instructor_id !== userId) {
      throw createError('Forbidden: Cannot enroll in an unpublished course', 403);
    }

    const enrollment = await prisma.enrollments.upsert({
      where: {
        user_id_course_id: { user_id: userId, course_id: courseId }
      },
      update: {
        status: 'enrolled',
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        left_at: null,
        enrolled_at: new Date()
      },
      create: {
        user_id: userId,
        course_id: courseId,
        status: 'enrolled',
        progress_percent: 0
      }
    });

    return {
      ...enrollment,
      progress_percent: Number(enrollment.progress_percent)
    };
  },

  async leaveCourse(userId, courseId) {
    assertValidUuid(courseId, 'Course');

    const enrollment = await prisma.enrollments.findFirst({
      where: {
        user_id: userId,
        course_id: courseId,
        status: { in: ['enrolled', 'completed'] },
        isDeleted: false
      }
    });
    if (!enrollment) {
      throw createError('Enrollment not found', 404);
    }

    const updated = await prisma.enrollments.update({
      where: { id: enrollment.id },
      data: {
        status: 'left',
        left_at: new Date()
      }
    });

    return {
      ...updated,
      progress_percent: Number(updated.progress_percent)
    };
  },

  async getMyEnrollments(userId) {
    const enrollments = await prisma.enrollments.findMany({
      where: {
        user_id: userId,
        status: { in: ['enrolled', 'completed'] },
        isDeleted: false,
        course: { isDeleted: false }
      },
      include: {
        course: {
          include: {
            instructor: { select: { id: true, full_name: true } },
            category: { select: { id: true, name: true } }
          }
        },
        last_lesson: { select: { id: true, title: true } },
        progress: {
          select: {
            lesson_id: true,
            is_completed: true,
            last_position_seconds: true,
            completed_at: true
          }
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    return enrollments.map((e) => ({
      ...e,
      progress_percent: Number(e.progress_percent)
    }));
  },

  async updateLessonProgress(userId, lessonId, payload = {}) {
    assertValidUuid(lessonId, 'Lesson');

    const isCompleted = payload.is_completed !== undefined ? Boolean(payload.is_completed) : true;
    const rawPosition = Number(payload.last_position_seconds ?? payload.lastPositionSeconds ?? 0);
    const lastPositionSeconds = Number.isFinite(rawPosition) && rawPosition >= 0
      ? Math.floor(rawPosition)
      : 0;

    const lesson = await prisma.lessons.findFirst({
      where: {
        id: lessonId,
        isDeleted: false,
        chapter: {
          isDeleted: false,
          course: { isDeleted: false }
        }
      },
      include: { chapter: true }
    });
    if (!lesson) {
      throw createError('Lesson not found', 404);
    }

    const courseId = lesson.chapter.course_id;
    const enrollment = await prisma.enrollments.findFirst({
      where: {
        user_id: userId,
        course_id: courseId,
        status: { in: ['enrolled', 'completed'] },
        isDeleted: false
      }
    });
    if (!enrollment) {
      throw createError('Forbidden: You must be enrolled in this course', 403);
    }

    await prisma.progress.upsert({
      where: {
        enrollment_id_lesson_id: {
          enrollment_id: enrollment.id,
          lesson_id: lessonId
        }
      },
      update: {
        is_completed: isCompleted,
        last_position_seconds: lastPositionSeconds,
        completed_at: isCompleted ? new Date() : null
      },
      create: {
        enrollment_id: enrollment.id,
        lesson_id: lessonId,
        is_completed: isCompleted,
        last_position_seconds: lastPositionSeconds,
        completed_at: isCompleted ? new Date() : null
      }
    });

    const [totalLessons, completedLessons] = await Promise.all([
      prisma.lessons.count({
        where: { isDeleted: false, chapter: { course_id: courseId, isDeleted: false } }
      }),
      prisma.progress.count({
        where: {
          enrollment_id: enrollment.id,
          is_completed: true,
          lesson: { isDeleted: false, chapter: { isDeleted: false } }
        }
      })
    ]);

    const progressPercent = totalLessons > 0
      ? Math.min(100, Number(((completedLessons / totalLessons) * 100).toFixed(2)))
      : 0;

    const updated = await prisma.enrollments.update({
      where: { id: enrollment.id },
      data: {
        progress_percent: progressPercent,
        last_lesson_id: lessonId,
        status: progressPercent >= 100 ? 'completed' : 'enrolled',
        completed_at: progressPercent >= 100 ? (enrollment.completed_at || new Date()) : null
      },
      include: {
        last_lesson: { select: { id: true, title: true } },
        progress: {
          select: {
            lesson_id: true,
            is_completed: true,
            last_position_seconds: true,
            completed_at: true
          }
        }
      }
    });

    return {
      ...updated,
      progress_percent: Number(updated.progress_percent)
    };
  }
};

module.exports = enrollmentService;