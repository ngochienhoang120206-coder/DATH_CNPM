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

const isSafeHttpUrl = (url) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (_e) {
    return false;
  }
};

const parseBooleanFlag = (value) => value === true || value === 'true' || value === '1';

const courseService = {
  async listCategories() {
    return prisma.categories.findMany({
      where: { isDeleted: false },
      orderBy: { name: 'asc' }
    });
  },

  async listCourses({
    search = '',
    categoryId,
    instructorId,
    page = 1,
    limit = 12,
    includeUnpublished = false
  } = {}) {
    const pageNum = Math.max(Number(page) || 1, 1);
    const take = Math.min(Math.max(Number(limit) || 12, 1), 50);
    const skip = (pageNum - 1) * take;
    const showUnpublished = parseBooleanFlag(includeUnpublished);
    const cleanSearch = String(search || '').trim();

    if (categoryId && !UUID_REGEX.test(String(categoryId))) {
      return {
        items: [],
        pagination: { page: pageNum, limit: take, total: 0, totalPages: 0 }
      };
    }

    if (instructorId && !UUID_REGEX.test(String(instructorId))) {
      return {
        items: [],
        pagination: { page: pageNum, limit: take, total: 0, totalPages: 0 }
      };
    }

    const where = {
      isDeleted: false,
      ...(showUnpublished ? {} : { is_published: true }),
      ...(categoryId ? { category_id: String(categoryId) } : {}),
      ...(instructorId ? { instructor_id: String(instructorId) } : {}),
      ...(cleanSearch
        ? {
            OR: [
              { title: { contains: cleanSearch, mode: 'insensitive' } },
              { description: { contains: cleanSearch, mode: 'insensitive' } }
            ]
          }
        : {})
    };

    const [items, total] = await Promise.all([
      prisma.courses.findMany({
        where,
        skip,
        take,
        orderBy: { createdAt: 'desc' },
        include: {
          instructor: { select: { id: true, full_name: true, email: true } },
          category: { select: { id: true, name: true, slug: true } },
          _count: {
            select: {
              chapters: { where: { isDeleted: false } },
              enrollments: {
                where: { isDeleted: false, status: { in: ['enrolled', 'completed'] } }
              }
            }
          }
        }
      }),
      prisma.courses.count({ where })
    ]);

    return {
      items,
      pagination: { page: pageNum, limit: take, total, totalPages: Math.ceil(total / take) }
    };
  },

  async getCourseById(courseId) {
    assertValidUuid(courseId, 'Course');

    const course = await prisma.courses.findFirst({
      where: { id: courseId, isDeleted: false },
      include: {
        instructor: {
          select: { id: true, full_name: true, email: true, avatar_url: true, bio: true }
        },
        category: { select: { id: true, name: true, slug: true } },
        chapters: {
          where: { isDeleted: false },
          orderBy: { position: 'asc' },
          include: {
            lessons: {
              where: { isDeleted: false },
              orderBy: { position: 'asc' },
              include: {
                materials: {
                  where: { isDeleted: false },
                  orderBy: { position: 'asc' }
                }
              }
            }
          }
        },
        assessments: {
          where: { isDeleted: false },
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            title: true,
            type: true,
            due_at: true,
            time_limit_minutes: true,
            max_attempts: true,
            pass_score: true
          }
        }
      }
    });

    if (!course) {
      throw createError('Course not found', 404);
    }
    return course;
  },

  async verifyCourseOwnership(courseId, user) {
    assertValidUuid(courseId, 'Course');

    const course = await prisma.courses.findFirst({
      where: { id: courseId, isDeleted: false }
    });
    if (!course) {
      throw createError('Course not found', 404);
    }
    if (user.role !== 'admin' && course.instructor_id !== user.id) {
      throw createError('Forbidden: You do not own this course', 403);
    }
    return course;
  },

  async createCourse(user, payload = {}) {
    const {
      title,
      description,
      prerequisites,
      thumbnail_url,
      thumbnailUrl,
      category_id,
      categoryId,
      is_published
    } = payload;

    if (!title || !String(title).trim()) {
      throw createError('Course title is required', 400);
    }

    const rawCategoryId = category_id ?? categoryId ?? null;
    let resolvedCategoryId = null;
    if (rawCategoryId) {
      assertValidUuid(rawCategoryId, 'Category');
      const cat = await prisma.categories.findFirst({
        where: { id: rawCategoryId, isDeleted: false }
      });
      if (!cat) throw createError('Category not found', 404);
      resolvedCategoryId = cat.id;
    }

    const rawThumb = (thumbnail_url ?? thumbnailUrl ?? '').trim();
    if (rawThumb && !isSafeHttpUrl(rawThumb)) {
      throw createError('thumbnail_url must be a valid http or https URL', 400);
    }

    const published = is_published !== undefined ? parseBooleanFlag(is_published) : true;
    return prisma.courses.create({
      data: {
        instructor_id: user.id,
        category_id: resolvedCategoryId,
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        prerequisites: prerequisites ? String(prerequisites).trim() : null,
        thumbnail_url: rawThumb || null,
        is_published: published,
        published_at: published ? new Date() : null
      }
    });
  },

  async updateCourse(courseId, user, payload = {}) {
    const existing = await this.verifyCourseOwnership(courseId, user);
    const data = {};

    if (payload.title !== undefined) {
      const trimmedTitle = String(payload.title || '').trim();
      if (!trimmedTitle) throw createError('Course title cannot be empty', 400);
      data.title = trimmedTitle;
    }
    if (payload.description !== undefined) {
      data.description = payload.description ? String(payload.description).trim() : null;
    }
    if (payload.prerequisites !== undefined) {
      data.prerequisites = payload.prerequisites ? String(payload.prerequisites).trim() : null;
    }
    if (payload.thumbnail_url !== undefined || payload.thumbnailUrl !== undefined) {
      const rawThumb = String(payload.thumbnail_url ?? payload.thumbnailUrl ?? '').trim();
      if (rawThumb && !isSafeHttpUrl(rawThumb)) {
        throw createError('thumbnail_url must be a valid http or https URL', 400);
      }
      data.thumbnail_url = rawThumb || null;
    }
    if (payload.category_id !== undefined || payload.categoryId !== undefined) {
      const rawCategoryId = payload.category_id ?? payload.categoryId ?? null;
      if (rawCategoryId) {
        assertValidUuid(rawCategoryId, 'Category');
        const cat = await prisma.categories.findFirst({
          where: { id: rawCategoryId, isDeleted: false }
        });
        if (!cat) throw createError('Category not found', 404);
        data.category_id = cat.id;
      } else {
        data.category_id = null;
      }
    }
    if (payload.is_published !== undefined) {
      data.is_published = parseBooleanFlag(payload.is_published);
      if (data.is_published && !existing.published_at) data.published_at = new Date();
    }

    return prisma.courses.update({
      where: { id: courseId },
      data
    });
  },

  async softDeleteCourse(courseId, user) {
    const existing = await this.verifyCourseOwnership(courseId, user);
    const now = new Date();

    return prisma.$transaction(async (tx) => {
      const deleted = await tx.courses.update({
        where: { id: courseId },
        data: {
          isDeleted: true,
          is_published: false,
          deletedAt: now,
          deletedBy: user.id
        }
      });

      if (user.role === 'admin') {
        await tx.admin_logs.create({
          data: {
            admin_id: user.id,
            action: 'DELETE_COURSE',
            target_type: 'course',
            target_id: courseId,
            detail: { title: existing.title, deletedAt: now.toISOString() }
          }
        });
      }
      return deleted;
    });
  },

  async createChapter(courseId, user, payload = {}) {
    await this.verifyCourseOwnership(courseId, user);
    const title = String(payload.title || '').trim();
    if (!title) {
      throw createError('Chapter title is required', 400);
    }

    let pos = payload.position !== undefined && payload.position !== ''
      ? Number(payload.position)
      : null;

    if (!Number.isInteger(pos) || pos < 1) {
      const lastChapter = await prisma.chapters.findFirst({
        where: { course_id: courseId },
        orderBy: { position: 'desc' },
        select: { position: true }
      });
      pos = (lastChapter?.position || 0) + 1;
    }

    return prisma.chapters.create({
      data: {
        course_id: courseId,
        title,
        position: pos
      }
    });
  },

  async createLesson(chapterId, user, payload = {}) {
    assertValidUuid(chapterId, 'Chapter');

    const title = String(payload.title || '').trim();
    if (!title) {
      throw createError('Lesson title is required', 400);
    }

    const chapter = await prisma.chapters.findFirst({
      where: { id: chapterId, isDeleted: false },
      include: { course: true }
    });
    if (!chapter) {
      throw createError('Chapter not found', 404);
    }
    await this.verifyCourseOwnership(chapter.course_id, user);

    let pos = payload.position !== undefined && payload.position !== ''
      ? Number(payload.position)
      : null;

    if (!Number.isInteger(pos) || pos < 1) {
      const lastLesson = await prisma.lessons.findFirst({
        where: { chapter_id: chapterId },
        orderBy: { position: 'desc' },
        select: { position: true }
      });
      pos = (lastLesson?.position || 0) + 1;
    }

    const lesson = await prisma.lessons.create({
      data: {
        chapter_id: chapterId,
        title,
        position: pos
      }
    });

    if (chapter.course?.is_published) {
      try {
        const enrolled = await prisma.enrollments.findMany({
          where: {
            course_id: chapter.course_id,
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
              message: `New lesson "${title}" has been added to "${chapter.course.title}".`,
              link: `/learn/${chapter.course_id}`,
              is_read: false
            }))
          });
        }
      } catch (_e) {
        // Non-blocking notification failure
      }
    }

    return lesson;
  },

  async createMaterial(lessonId, user, payload = {}) {
    assertValidUuid(lessonId, 'Lesson');

    const lesson = await prisma.lessons.findFirst({
      where: { id: lessonId, isDeleted: false },
      include: { chapter: true }
    });
    if (!lesson) {
      throw createError('Lesson not found', 404);
    }
    await this.verifyCourseOwnership(lesson.chapter.course_id, user);

    const { type, title, url, content, duration_seconds, position } = payload;
    if (!['video', 'text'].includes(type)) {
      throw createError('Material type must be video or text', 400);
    }

    const cleanUrl = url ? String(url).trim() : null;
    if (type === 'video') {
      if (!cleanUrl || !isSafeHttpUrl(cleanUrl)) {
        throw createError('A valid http or https video URL is required', 400);
      }
    } else if (cleanUrl && !isSafeHttpUrl(cleanUrl)) {
      throw createError('Material URL must be a valid http or https URL', 400);
    }

    const parsedDuration =
      duration_seconds !== undefined && duration_seconds !== null && duration_seconds !== ''
        ? Math.max(0, Math.floor(Number(duration_seconds) || 0))
        : null;

    const parsedPosition =
      position !== undefined && position !== null && position !== ''
        ? Math.max(0, Math.floor(Number(position) || 0))
        : 0;

    return prisma.materials.create({
      data: {
        lesson_id: lessonId,
        type,
        title: title ? String(title).trim() : null,
        url: cleanUrl,
        content: content !== undefined && content !== null ? String(content) : null,
        duration_seconds: parsedDuration,
        position: parsedPosition
      }
    });
  }
};

module.exports = courseService;