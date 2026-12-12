const path = require('path');
const jwt = require('jsonwebtoken');
const redis = require('../config/redis');
const prisma = require('../config/db');

let Y = null;
try {
  Y = require('yjs');
} catch (_e) {
  try {
    Y = require(path.resolve(__dirname, '../../../frontend/node_modules/yjs'));
  } catch (_e2) {
    Y = null;
  }
}

const ROOM_TTL_SECONDS = 24 * 60 * 60; // 24h TTL as specified in Sequence Diagram
const SNAPSHOT_INTERVAL_MS = 30 * 1000; // Periodic checkpoint every 30s
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const getJwtSecret = () =>
  process.env.JWT_SECRET || process.env.ACCESS_TOKEN_SECRET || 'replace_with_strong_jwt_secret_key';

const parseCookieToken = (cookieHeader = '') => {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';').map((c) => c.trim());
  for (const pair of pairs) {
    if (pair.startsWith('access_token=')) {
      return decodeURIComponent(pair.slice('access_token='.length));
    }
    if (pair.startsWith('accessToken=')) {
      return decodeURIComponent(pair.slice('accessToken='.length));
    }
  }
  return null;
};

const toByteArray = (raw) => {
  if (!raw) return null;
  try {
    const arr =
      typeof raw === 'string'
        ? JSON.parse(raw)
        : Array.isArray(raw)
        ? raw
        : Object.values(raw);
    return Array.from(arr);
  } catch (_e) {
    return null;
  }
};

const isAuthorizedInRoom = (socket, sessionId) =>
  Boolean(sessionId && socket.sessionId === sessionId && socket.rooms.has(sessionId));

module.exports = function initClassroomSocket(io) {
  const activeSessions = new Map(); // sessionId -> { courseId, hostId, codeSnapshot, notesSnapshot }
  const roomCache = new Map(); // sessionId -> hot in-memory state + ordered Redis writeQueue

  const ensureRoomState = (sessionId) => {
    let room = roomCache.get(sessionId);
    if (!room) {
      room = {
        hydrated: false,
        hydratePromise: null,
        strokes: [],
        lastSerialized: null,
        pendingStrokes: [],
        wbFlushScheduled: false,
        yjsState: null,
        yjsFlushScheduled: false,
        notes: '',
        notesFlushScheduled: false,
        writeQueue: Promise.resolve()
      };
      roomCache.set(sessionId, room);
    }
    return room;
  };

  const enqueueRoomTask = (sessionId, taskFn) => {
    const room = ensureRoomState(sessionId);
    room.writeQueue = room.writeQueue
      .then(() => taskFn(room))
      .catch((err) => {
        console.error(`Redis writeQueue error [${sessionId}]:`, err.message);
      });
    return room.writeQueue;
  };

  const scheduleWhiteboardFlush = (sessionId) => {
    const room = ensureRoomState(sessionId);
    if (room.wbFlushScheduled) return;
    room.wbFlushScheduled = true;
    enqueueRoomTask(sessionId, async (r) => {
      r.wbFlushScheduled = false;
      if (!r.pendingStrokes.length) return;
      const batch = r.pendingStrokes.splice(0, r.pendingStrokes.length);
      const key = `room:${sessionId}:whiteboard`;
      await redis.pipeline().rpush(key, ...batch).expire(key, ROOM_TTL_SECONDS).exec();
    });
  };

  const scheduleYjsFlush = (sessionId) => {
    const room = ensureRoomState(sessionId);
    if (room.yjsFlushScheduled) return;
    room.yjsFlushScheduled = true;
    enqueueRoomTask(sessionId, async (r) => {
      r.yjsFlushScheduled = false;
      if (!r.yjsState || r.yjsState.length === 0) return;
      await redis.set(`room:${sessionId}:yjs`, JSON.stringify(r.yjsState), 'EX', ROOM_TTL_SECONDS);
    });
  };

  const scheduleNotesFlush = (sessionId) => {
    const room = ensureRoomState(sessionId);
    if (room.notesFlushScheduled) return;
    room.notesFlushScheduled = true;
    enqueueRoomTask(sessionId, async (r) => {
      r.notesFlushScheduled = false;
      await redis.set(`room:${sessionId}:notes`, r.notes || '', 'EX', ROOM_TTL_SECONDS);
    });
  };

  const hydrateRoomFromStorage = async (sessionId) => {
    const room = ensureRoomState(sessionId);
    if (room.hydrated) return room;
    if (room.hydratePromise) return room.hydratePromise;

    room.hydratePromise = (async () => {
      const [strokes, rawYjs, notes] = await Promise.all([
        redis.lrange(`room:${sessionId}:whiteboard`, 0, -1),
        redis.get(`room:${sessionId}:yjs`),
        redis.get(`room:${sessionId}:notes`)
      ]);

      let whiteboard = [];
      for (const s of strokes) {
        try {
          whiteboard.push(JSON.parse(s));
        } catch (_e) {
          // Ignore malformed stroke entry
        }
      }

      let yjsState = toByteArray(rawYjs);
      let resolvedNotes = notes || '';

      // Fallback to PostgreSQL sessions table if Redis cache is empty
      if (whiteboard.length === 0 && !yjsState && !resolvedNotes && UUID_REGEX.test(sessionId)) {
        const dbSession = await prisma.sessions
          .findFirst({
            where: {
              OR: [{ id: sessionId }, { course_id: sessionId }],
              isDeleted: false
            },
            orderBy: { started_at: 'desc' }
          })
          .catch(() => null);

        if (dbSession) {
          if (Array.isArray(dbSession.whiteboard_snapshot)) {
            whiteboard = dbSession.whiteboard_snapshot;
          }
          if (dbSession.notes_snapshot) {
            resolvedNotes = dbSession.notes_snapshot;
          }
        }
      }

      if (whiteboard.length > 0) {
        room.strokes = [...whiteboard, ...room.strokes];
        room.lastSerialized = JSON.stringify(room.strokes[room.strokes.length - 1]);
      }

      if (yjsState && yjsState.length > 0) {
        if (Y && room.yjsState && room.yjsState.length > 0) {
          try {
            const merged = Y.mergeUpdates([
              new Uint8Array(yjsState),
              new Uint8Array(room.yjsState)
            ]);
            room.yjsState = Array.from(merged);
          } catch (_e) {
            room.yjsState = yjsState;
          }
        } else if (!room.yjsState) {
          room.yjsState = yjsState;
        }
      }

      if (!room.notes && resolvedNotes) {
        room.notes = resolvedNotes;
      }

      room.hydrated = true;
      room.hydratePromise = null;
      return room;
    })();

    return room.hydratePromise;
  };

  const getRoomSnapshot = async (sessionId) => {
    const room = await hydrateRoomFromStorage(sessionId);
    return {
      sessionId,
      whiteboard: [...room.strokes],
      yjsState: room.yjsState ? [...room.yjsState] : null,
      notes: room.notes || '',
      syncedAt: new Date().toISOString()
    };
  };

  const resolveCourseForRoom = async (sessionId, courseId) => {
    if (courseId && UUID_REGEX.test(String(courseId))) {
      const course = await prisma.courses.findFirst({
        where: { id: String(courseId), isDeleted: false },
        select: { id: true, instructor_id: true }
      });
      if (course) return course;
    }

    if (sessionId && UUID_REGEX.test(String(sessionId))) {
      const course = await prisma.courses.findFirst({
        where: { id: String(sessionId), isDeleted: false },
        select: { id: true, instructor_id: true }
      });
      if (course) return course;

      const existingSession = await prisma.sessions.findFirst({
        where: { id: String(sessionId), isDeleted: false },
        select: {
          course: {
            select: { id: true, instructor_id: true, isDeleted: true }
          }
        }
      });
      if (existingSession?.course && !existingSession.course.isDeleted) {
        return {
          id: existingSession.course.id,
          instructor_id: existingSession.course.instructor_id
        };
      }
    }

    return null;
  };

  const persistSnapshotToDatabase = async (sessionId, extra = {}) => {
    if (!sessionId) return null;
    try {
      const room = roomCache.get(sessionId);
      if (room) {
        await room.writeQueue;
      }

      const meta = activeSessions.get(sessionId) || {};
      const snapshot = await getRoomSnapshot(sessionId);

      let decodedCode = '';
      if (Y && snapshot.yjsState && snapshot.yjsState.length > 0) {
        try {
          const ydoc = new Y.Doc();
          Y.applyUpdate(ydoc, new Uint8Array(snapshot.yjsState));
          decodedCode = ydoc.getText('monaco').toString();
          ydoc.destroy();
        } catch (_e) {
          decodedCode = '';
        }
      }

      if (!decodedCode) {
        decodedCode =
          extra.codeSnapshot !== undefined ? extra.codeSnapshot : meta.codeSnapshot || '';
      }

      const notesSnapshot =
        extra.notesSnapshot !== undefined
          ? extra.notesSnapshot
          : meta.notesSnapshot !== undefined
          ? meta.notesSnapshot
          : snapshot.notes;

      const course = await resolveCourseForRoom(sessionId, extra.courseId || meta.courseId);
      if (!course) return null;

      const hostId = extra.hostId || meta.hostId || course.instructor_id;

      if (UUID_REGEX.test(sessionId)) {
        const existingById = await prisma.sessions.findUnique({ where: { id: sessionId } });
        if (existingById) {
          return prisma.sessions.update({
            where: { id: sessionId },
            data: {
              whiteboard_snapshot: snapshot.whiteboard,
              code_snapshot: decodedCode,
              notes_snapshot: notesSnapshot,
              ...(extra.endedAt ? { ended_at: extra.endedAt } : {})
            }
          });
        }

        return prisma.sessions.create({
          data: {
            id: sessionId,
            course_id: course.id,
            host_id: hostId,
            started_at: new Date(),
            ended_at: extra.endedAt || null,
            whiteboard_snapshot: snapshot.whiteboard,
            code_snapshot: decodedCode,
            notes_snapshot: notesSnapshot
          }
        });
      }

      const existingCourseSession = await prisma.sessions.findFirst({
        where: { course_id: course.id, isDeleted: false },
        orderBy: { started_at: 'desc' }
      });

      if (existingCourseSession) {
        return prisma.sessions.update({
          where: { id: existingCourseSession.id },
          data: {
            whiteboard_snapshot: snapshot.whiteboard,
            code_snapshot: decodedCode,
            notes_snapshot: notesSnapshot,
            ...(extra.endedAt ? { ended_at: extra.endedAt } : {})
          }
        });
      }

      return prisma.sessions.create({
        data: {
          course_id: course.id,
          host_id: hostId,
          started_at: new Date(),
          ended_at: extra.endedAt || null,
          whiteboard_snapshot: snapshot.whiteboard,
          code_snapshot: decodedCode,
          notes_snapshot: notesSnapshot
        }
      });
    } catch (err) {
      console.error('persistSnapshotToDatabase error:', err.message);
      return null;
    }
  };

  const checkpointTimer = setInterval(() => {
    activeSessions.forEach((_meta, sessionId) => {
      persistSnapshotToDatabase(sessionId).catch(() => {});
    });
  }, SNAPSHOT_INTERVAL_MS);

  if (typeof checkpointTimer.unref === 'function') {
    checkpointTimer.unref();
  }

  io.use(async (socket, next) => {
    try {
      let candidateUser = null;
      const { ticket, token } = socket.handshake.auth || {};

      if (ticket) {
        const rawUser = await redis.get(`socket_ticket:${ticket}`);
        if (rawUser) {
          await redis.del(`socket_ticket:${ticket}`);
          await redis.set(`socket_session:${ticket}`, rawUser, 'EX', ROOM_TTL_SECONDS);
          candidateUser = JSON.parse(rawUser);
        } else {
          const reconnectUser = await redis.get(`socket_session:${ticket}`);
          if (reconnectUser) {
            candidateUser = JSON.parse(reconnectUser);
          }
        }
      }

      if (!candidateUser) {
        const jwtToken = token || parseCookieToken(socket.handshake.headers?.cookie);
        if (jwtToken) {
          const decoded = jwt.verify(jwtToken, getJwtSecret());
          candidateUser = {
            id: decoded.id || decoded.userId,
            email: decoded.email,
            fullName: decoded.fullName || decoded.full_name || decoded.email,
            role: decoded.role
          };
        }
      }

      if (!candidateUser?.id || !UUID_REGEX.test(String(candidateUser.id))) {
        return next(new Error('UNAUTHORIZED_SOCKET'));
      }

      const dbUser = await prisma.users.findFirst({
        where: { id: String(candidateUser.id), isDeleted: false },
        select: {
          id: true,
          email: true,
          full_name: true,
          status: true,
          role: { select: { name: true } }
        }
      });

      if (!dbUser || dbUser.status === 'banned') {
        return next(new Error('UNAUTHORIZED_SOCKET'));
      }

      socket.user = {
        id: dbUser.id,
        email: dbUser.email,
        fullName: candidateUser.fullName || dbUser.full_name || dbUser.email,
        full_name: dbUser.full_name,
        role: dbUser.role?.name || candidateUser.role
      };

      return next();
    } catch (_err) {
      return next(new Error('UNAUTHORIZED_SOCKET'));
    }
  });

  const broadcastParticipants = async (sessionId) => {
    const sockets = await io.in(sessionId).fetchSockets();
    const map = new Map();
    sockets.forEach((s) => {
      if (s.user?.id) {
        map.set(s.user.id, {
          id: s.user.id,
          fullName: s.user.fullName || s.user.full_name || s.user.email,
          role: s.user.role
        });
      }
    });
    const list = Array.from(map.values());
    io.to(sessionId).emit('room:participants', list);
    return list;
  };

  io.on('connection', (socket) => {
    const handleJoinOrSync = async ({ sessionId, courseId } = {}) => {
      const roomId = sessionId || courseId;
      if (!roomId) return;

      try {
        const resolvedCourse = await resolveCourseForRoom(roomId, courseId);

        if (socket.user?.role === 'student') {
          if (!resolvedCourse) {
            socket.emit('room:error', { message: 'Forbidden: Course session not found' });
            return socket.disconnect();
          }

          const enrolled = await prisma.enrollments.findFirst({
            where: {
              user_id: socket.user.id,
              course_id: resolvedCourse.id,
              status: { in: ['enrolled', 'completed'] },
              isDeleted: false
            }
          });

          if (!enrolled) {
            socket.emit('room:error', { message: 'Forbidden: Not enrolled in this course' });
            return socket.disconnect();
          }
        }

        if (socket.sessionId && socket.sessionId !== roomId) {
          await socket.leave(socket.sessionId);
        }

        socket.sessionId = roomId;
        const prevMeta = activeSessions.get(roomId) || {};
        activeSessions.set(roomId, {
          ...prevMeta,
          courseId: resolvedCourse?.id || courseId || prevMeta.courseId || roomId,
          hostId:
            socket.user?.role === 'instructor'
              ? socket.user.id
              : prevMeta.hostId || resolvedCourse?.instructor_id || socket.user?.id
        });

        await socket.join(roomId);

        const snapshot = await getRoomSnapshot(roomId);
        const participants = await broadcastParticipants(roomId);

        socket.emit('whiteboard:clear');
        socket.emit('room:state-sync', {
          ...snapshot,
          replaceCanvas: true,
          participants
        });

        socket.to(roomId).emit('room:user-joined', socket.user);
      } catch (err) {
        console.error('room:join/sync error:', err.message);
      }
    };

    socket.on('room:join', handleJoinOrSync);
    socket.on('room:reconnect', handleJoinOrSync);
    socket.on('room:sync-request', handleJoinOrSync);

    socket.on('whiteboard:draw', ({ sessionId, fabricObject, sentAt } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId) || !fabricObject) return;
      try {
        const room = ensureRoomState(sessionId);
        const serialized = JSON.stringify(fabricObject);

        if (room.lastSerialized !== serialized) {
          room.strokes.push(fabricObject);
          room.lastSerialized = serialized;
          room.pendingStrokes.push(serialized);
          scheduleWhiteboardFlush(sessionId);
        }

        socket.to(sessionId).emit('whiteboard:draw', {
          fabricObject,
          sentAt: sentAt ?? null,
          senderId: socket.user?.id || socket.id
        });
      } catch (err) {
        console.error('whiteboard:draw error:', err.message);
      }
    });

    socket.on('whiteboard:snapshot', ({ sessionId, objects } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId) || !Array.isArray(objects)) return;
      try {
        const room = ensureRoomState(sessionId);
        const serializedList = objects.map((obj) => JSON.stringify(obj));

        room.strokes = [...objects];
        room.pendingStrokes = [];
        room.lastSerialized = serializedList.length
          ? serializedList[serializedList.length - 1]
          : null;

        socket.to(sessionId).emit('whiteboard:clear');
        socket.to(sessionId).emit('room:state-sync', {
          sessionId,
          whiteboard: objects,
          replaceCanvas: true
        });

        enqueueRoomTask(sessionId, async () => {
          const key = `room:${sessionId}:whiteboard`;
          const pipe = redis.pipeline().del(key);
          if (serializedList.length > 0) {
            pipe.rpush(key, ...serializedList).expire(key, ROOM_TTL_SECONDS);
          }
          await pipe.exec();
        });
      } catch (err) {
        console.error('whiteboard:snapshot error:', err.message);
      }
    });

    socket.on('whiteboard:clear', ({ sessionId } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId)) return;
      try {
        const room = ensureRoomState(sessionId);
        room.strokes = [];
        room.pendingStrokes = [];
        room.lastSerialized = null;

        socket.to(sessionId).emit('whiteboard:clear');

        enqueueRoomTask(sessionId, async () => {
          await redis.del(`room:${sessionId}:whiteboard`);
        });
      } catch (err) {
        console.error('whiteboard:clear error:', err.message);
      }
    });

    socket.on('code:yjs-update', ({ sessionId, update, codeSnapshot, sentAt } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId) || !update) return;
      try {
        const incomingArray = toByteArray(update);
        if (!incomingArray) return;

        const room = ensureRoomState(sessionId);
        if (Y && room.yjsState && room.yjsState.length > 0) {
          try {
            const merged = Y.mergeUpdates([
              new Uint8Array(room.yjsState),
              new Uint8Array(incomingArray)
            ]);
            room.yjsState = Array.from(merged);
          } catch (_e) {
            room.yjsState = incomingArray;
          }
        } else {
          room.yjsState = incomingArray;
        }

        if (typeof codeSnapshot === 'string') {
          const prevMeta = activeSessions.get(sessionId) || {};
          activeSessions.set(sessionId, { ...prevMeta, codeSnapshot });
        }

        socket.to(sessionId).emit('code:yjs-update', {
          update: incomingArray,
          sentAt: sentAt ?? null,
          senderId: socket.user?.id || socket.id
        });

        scheduleYjsFlush(sessionId);
      } catch (err) {
        console.error('code:yjs-update error:', err.message);
      }
    });

    socket.on('code:awareness', ({ sessionId, cursor } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId) || !socket.user) return;
      io.to(sessionId).emit('code:awareness', {
        userId: socket.user.id,
        fullName: socket.user.fullName || socket.user.full_name || socket.user.email,
        cursor
      });
    });

    socket.on('notes:update', ({ sessionId, notes } = {}) => {
      if (!isAuthorizedInRoom(socket, sessionId)) return;
      try {
        const cleanNotes = notes || '';
        const room = ensureRoomState(sessionId);
        room.notes = cleanNotes;

        const prevMeta = activeSessions.get(sessionId) || {};
        activeSessions.set(sessionId, { ...prevMeta, notesSnapshot: cleanNotes });

        socket.to(sessionId).emit('notes:update', { notes: cleanNotes });
        scheduleNotesFlush(sessionId);
      } catch (err) {
        console.error('notes:update error:', err.message);
      }
    });

    socket.on('room:end-session', async ({ sessionId, codeSnapshot, notesSnapshot } = {}, ack) => {
      if (!isAuthorizedInRoom(socket, sessionId)) {
        if (typeof ack === 'function') {
          ack({ success: false, message: 'Forbidden: Not authorized in this classroom session' });
        }
        return;
      }
      try {
        const savedRecord = await persistSnapshotToDatabase(sessionId, {
          codeSnapshot,
          notesSnapshot,
          endedAt: new Date()
        });
        activeSessions.delete(sessionId);
        roomCache.delete(sessionId);
        io.to(sessionId).emit('room:session-saved', {
          sessionId,
          savedRecordId: savedRecord?.id || sessionId
        });
        if (typeof ack === 'function') {
          ack({ success: true, sessionId, savedRecordId: savedRecord?.id || sessionId });
        }
      } catch (err) {
        console.error('room:end-session error:', err.message);
        if (typeof ack === 'function') {
          ack({ success: false, message: err.message });
        }
      }
    });

    socket.on('disconnect', async () => {
      if (socket.sessionId) {
        const sid = socket.sessionId;
        try {
          const remaining = await broadcastParticipants(sid);
          if (remaining.length === 0 && activeSessions.has(sid)) {
            await persistSnapshotToDatabase(sid);
            activeSessions.delete(sid);
            roomCache.delete(sid);
          }
        } catch (_e) {
          // Ignore disconnect broadcast errors
        }
      }
    });
  });
};