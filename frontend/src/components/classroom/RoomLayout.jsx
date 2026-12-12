import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { connectClassroomSocket } from '../../services/socket';
import RoomHeader from './RoomHeader';
import CollaborativeWhiteboard from './CollaborativeWhiteboard';
import CollaborativeCodeEditor from './CollaborativeCodeEditor';
import Sidebar from './Sidebar';

export default function RoomLayout({ courseId: propCourseId, sessionId: propSessionId, onClose }) {
  const params = useParams();
  const navigate = useNavigate();

  const courseId = propCourseId || params.courseId || 'demo-course-id';
  const sessionId = propSessionId || params.sessionId || courseId;

  const [viewMode, setViewMode] = useState('half');
  const [leftWidth, setLeftWidth] = useState(50);
  const [isDragging, setIsDragging] = useState(false);
  const [isSidebarExpanded, setIsSidebarExpanded] = useState(true);

  const [socket, setSocket] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionState, setConnectionState] = useState('connecting'); // 'connected' | 'reconnecting' | 'disconnected'
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [roomError, setRoomError] = useState('');
  const [toastBanner, setToastBanner] = useState(null); // { type: 'warning' | 'error' | 'success', text: string, spinning: boolean }

  const [participants, setParticipants] = useState([]);
  const [remoteCursors, setRemoteCursors] = useState({});
  const [codeSnapshot, setCodeSnapshot] = useState('');
  const [notesSnapshot, setNotesSnapshot] = useState('');

  const containerRef = useRef(null);
  const hadConnectedOnceRef = useRef(false);
  const forbiddenRef = useRef(false);
  const toastTimeoutRef = useRef(null);

  const showConnectionToast = useCallback((type, text, spinning = false, autoHideMs = 0) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
      toastTimeoutRef.current = null;
    }
    setToastBanner({ type, text, spinning });
    if (autoHideMs > 0) {
      toastTimeoutRef.current = setTimeout(() => {
        setToastBanner(null);
      }, autoHideMs);
    }
  }, []);

  useEffect(() => {
    let activeSocket = null;
    let isMounted = true;
    hadConnectedOnceRef.current = false;
    forbiddenRef.current = false;
    setRoomError('');

    connectClassroomSocket()
      .then((s) => {
        if (!isMounted) {
          s.disconnect();
          return;
        }
        activeSocket = s;
        setSocket(s);

        s.on('connect', () => {
          if (forbiddenRef.current) {
            s.disconnect();
            return;
          }
          setIsConnected(true);
          setConnectionState('connected');
          setReconnectAttempt(0);

          if (hadConnectedOnceRef.current) {
            showConnectionToast(
              'success',
              'Connected — Synchronizing latest whiteboard and code state...',
              false,
              3500
            );
            s.emit('room:reconnect', { sessionId, courseId });
          } else {
            hadConnectedOnceRef.current = true;
            s.emit('room:join', { sessionId, courseId });
          }
        });

        s.on('room:error', (payload) => {
          forbiddenRef.current = true;
          const message =
            payload?.message || 'Forbidden: You must be enrolled in this course to join this room.';
          setRoomError(message);
          setIsConnected(false);
          setConnectionState('disconnected');
          s.io.opts.reconnection = false;
          s.disconnect();
        });

        s.on('disconnect', (reason) => {
          setIsConnected(false);
          if (forbiddenRef.current || reason === 'io client disconnect') {
            setConnectionState('disconnected');
            return;
          }
          setConnectionState('reconnecting');
          showConnectionToast('warning', 'Connection lost. Reconnecting...', true, 0);
          if (reason === 'io server disconnect') {
            s.connect();
          }
        });

        s.on('connect_error', () => {
          if (forbiddenRef.current) return;
          setIsConnected(false);
          setConnectionState('reconnecting');
          showConnectionToast('error', 'Connection lost. Attempting to reconnect...', true, 0);
        });

        s.io.on('reconnect_attempt', (attempt) => {
          if (forbiddenRef.current) return;
          setIsConnected(false);
          setConnectionState('reconnecting');
          setReconnectAttempt(attempt);
          showConnectionToast('warning', `Reconnecting... (Attempt #${attempt})`, true, 0);
        });

        s.io.on('reconnect', () => {
          if (forbiddenRef.current) return;
          setIsConnected(true);
          setConnectionState('connected');
          setReconnectAttempt(0);
          showConnectionToast(
            'success',
            'Reconnected — Classroom state restored successfully!',
            false,
            3500
          );
        });

        s.on('room:participants', (list) => {
          if (Array.isArray(list)) setParticipants(list);
        });

        s.on('room:user-joined', (user) => {
          if (!user?.id) return;
          setParticipants((prev) => {
            if (prev.some((p) => p.id === user.id)) return prev;
            return [...prev, user];
          });
        });

        s.on('room:state-sync', ({ notes, participants: syncedParticipants }) => {
          if (typeof notes === 'string') setNotesSnapshot(notes);
          if (Array.isArray(syncedParticipants)) setParticipants(syncedParticipants);
        });

        s.on('notes:update', ({ notes }) => {
          if (typeof notes === 'string') setNotesSnapshot(notes);
        });

        s.on('code:awareness', (data) => {
          if (data?.userId && data?.cursor) {
            setRemoteCursors((prev) => ({
              ...prev,
              [data.userId]: { ...data.cursor, fullName: data.fullName }
            }));
          }
        });
      })
      .catch((err) => {
        if (!isMounted) return;
        const status = err?.response?.status;
        if (status === 401 || status === 403) {
          forbiddenRef.current = true;
          setRoomError(
            err.response?.data?.message ||
              'Access Denied: Please sign in with an enrolled account to enter the live classroom.'
          );
          setConnectionState('disconnected');
        } else {
          setIsConnected(false);
          setConnectionState('disconnected');
          showConnectionToast('error', 'Unable to connect to classroom server.', false, 0);
        }
      });

    // Browser DevTools Network Offline/Online listeners for immediate UI feedback & resync
    const handleBrowserOffline = () => {
      if (forbiddenRef.current) return;
      setIsConnected(false);
      setConnectionState('reconnecting');
      showConnectionToast('warning', 'Network offline. Waiting to reconnect...', true, 0);
    };

    const handleBrowserOnline = () => {
      if (forbiddenRef.current) return;
      setConnectionState('reconnecting');
      showConnectionToast('warning', 'Network restored. Reconnecting...', true, 0);
      if (activeSocket) {
        if (!activeSocket.connected) {
          activeSocket.connect();
        } else {
          setIsConnected(true);
          setConnectionState('connected');
          activeSocket.emit('room:reconnect', { sessionId, courseId });
          showConnectionToast(
            'success',
            'Reconnected — Classroom state restored successfully!',
            false,
            3500
          );
        }
      }
    };

    window.addEventListener('offline', handleBrowserOffline);
    window.addEventListener('online', handleBrowserOnline);

    return () => {
      isMounted = false;
      window.removeEventListener('offline', handleBrowserOffline);
      window.removeEventListener('online', handleBrowserOnline);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      activeSocket?.disconnect();
    };
  }, [sessionId, courseId, showConnectionToast]);

  const handleNotesChange = (e) => {
    const val = e.target.value;
    setNotesSnapshot(val);
    socket?.emit('notes:update', { sessionId, notes: val });
  };

  const handleMouseDown = () => {
    setIsDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    document.body.style.cursor = 'default';
    document.body.style.userSelect = 'auto';
  };

  const handleMouseMove = useCallback(
    (e) => {
      if (!isDragging || !containerRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const newLeftWidth = ((e.clientX - containerRect.left) / containerRect.width) * 100;
      if (newLeftWidth > 20 && newLeftWidth < 80) setLeftWidth(newLeftWidth);
    },
    [isDragging]
  );

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
    }
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isDragging, handleMouseMove]);

  const handleSaveSession = () => {
    if (!socket || !isConnected) {
      showConnectionToast('error', 'Cannot save artifacts while disconnected.', false, 3500);
      return;
    }
    socket.emit(
      'room:end-session',
      {
        sessionId,
        codeSnapshot,
        notesSnapshot
      },
      (ack) => {
        if (ack?.success) {
          showConnectionToast(
            'success',
            'Session artifacts (Whiteboard, Code, Notes) saved to database!',
            false,
            4000
          );
        } else {
          showConnectionToast(
            'error',
            ack?.message || 'Failed to save session artifacts.',
            false,
            4000
          );
        }
      }
    );
  };

  const handleLeaveRoom = () => {
    socket?.disconnect();
    if (onClose) {
      onClose();
    } else {
      navigate(`/courses/${courseId}`);
    }
  };

  if (roomError) {
    return (
      <div className="min-h-screen bg-[#11151c] text-white flex items-center justify-center p-6 font-sans">
        <div
          role="alert"
          data-testid="room-forbidden-alert"
          className="max-w-md w-full bg-[#181f2c] border border-red-700/80 rounded-2xl p-8 text-center space-y-4 shadow-2xl"
        >
          <div className="text-3xl">🔒</div>
          <h1 className="text-lg font-extrabold text-red-400">
            Classroom Access Blocked (403 Forbidden)
          </h1>
          <p className="text-xs text-slate-300 leading-relaxed">{roomError}</p>
          <div className="pt-2 flex flex-wrap justify-center gap-3">
            <Link
              to={`/courses/${courseId}`}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold"
            >
              Go to Course Page
            </Link>
            <Link
              to="/"
              className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold"
            >
              Back to Catalog
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full h-screen bg-[#11151c] text-white overflow-hidden font-sans relative">
      <RoomHeader
        viewMode={viewMode}
        setViewMode={setViewMode}
        isConnected={isConnected}
        connectionState={connectionState}
        reconnectAttempt={reconnectAttempt}
        sessionId={sessionId}
        onSaveSession={handleSaveSession}
        onLeaveRoom={handleLeaveRoom}
      />

      {/* Corner Reconnection / Save Toast Banner */}
      {toastBanner && (
        <div
          role="status"
          data-testid="reconnection-toast-banner"
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl border shadow-2xl flex items-center gap-3 text-xs font-bold transition-all ${
            toastBanner.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-500 text-emerald-200'
              : toastBanner.type === 'error'
              ? 'bg-red-950/95 border-red-500 text-red-200'
              : 'bg-amber-950/95 border-amber-500 text-amber-200'
          }`}
        >
          {toastBanner.spinning ? (
            <span className="w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin shrink-0" />
          ) : (
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
          )}
          <span>{toastBanner.text}</span>
          <button
            type="button"
            onClick={() => setToastBanner(null)}
            className="ml-2 text-[11px] opacity-75 hover:opacity-100 underline"
          >
            ✕
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        className="flex flex-col md:flex-row flex-1 overflow-hidden p-2 sm:p-3 gap-2 md:gap-1 relative"
      >
        {isDragging && <div className="absolute inset-0 z-50 cursor-col-resize" />}

        {viewMode !== 'full-code' && (
          <div
            style={
              viewMode === 'full-whiteboard'
                ? { flex: 1 }
                : { '--split-width': `${leftWidth}%` }
            }
            className={`shrink-0 bg-white rounded-lg overflow-hidden shadow-lg border border-gray-700 relative ${
              viewMode === 'half' ? 'h-1/2 md:h-full w-full md:w-[var(--split-width)]' : 'flex-1'
            }`}
          >
            <div className="absolute top-4 left-4 z-10 text-[11px] font-bold text-gray-500 pointer-events-none">
              {viewMode === 'full-whiteboard'
                ? 'WHITEBOARD CANVAS (Fabric.js - Full Workspace)'
                : 'WHITEBOARD CANVAS (Fabric.js)'}
            </div>
            <CollaborativeWhiteboard socket={socket} sessionId={sessionId} />
          </div>
        )}

        {viewMode === 'half' && (
          <div
            className="hidden md:flex w-2 flex-col justify-center items-center cursor-col-resize group hover:bg-gray-700 rounded transition-colors z-10 shrink-0"
            onMouseDown={handleMouseDown}
          >
            <div className="w-1 h-1 bg-gray-500 rounded-full mb-1 group-hover:bg-blue-400" />
            <div className="w-1 h-1 bg-gray-500 rounded-full mb-1 group-hover:bg-blue-400" />
            <div className="w-1 h-1 bg-gray-500 rounded-full mb-1 group-hover:bg-blue-400" />
          </div>
        )}

        {viewMode !== 'full-whiteboard' && (
          <div className="flex-1 flex flex-col gap-3 min-w-0 min-h-0 pr-0 md:pr-1">
            <div
              className={`${
                viewMode === 'full-code' ? 'h-[70%]' : 'h-[65%]'
              } rounded-lg overflow-hidden shadow-lg border border-gray-700 bg-[#1e1e1e] relative transition-all duration-300`}
            >
              <CollaborativeCodeEditor
                socket={socket}
                sessionId={sessionId}
                onCodeChange={setCodeSnapshot}
              />
            </div>

            <div className="flex-1 bg-[#1c212c] rounded-lg border border-gray-700 flex flex-col shadow-lg overflow-hidden">
              <div className="p-2.5 text-xs font-bold tracking-wider border-b border-gray-700 flex items-center justify-between bg-[#151921]">
                <span>📝 SHARED SESSION NOTES</span>
                <span className="text-[10px] text-gray-400 font-normal">
                  Saved with session artifacts
                </span>
              </div>
              <textarea
                data-testid="shared-session-notes"
                value={notesSnapshot}
                onChange={handleNotesChange}
                placeholder="Write collaborative session notes, algorithm explanations, or review feedback here..."
                className="flex-1 w-full bg-[#161a23] text-gray-200 p-3 text-xs outline-none resize-none"
              />
            </div>
          </div>
        )}

        <Sidebar
          isExpanded={isSidebarExpanded}
          setIsExpanded={setIsSidebarExpanded}
          participants={participants}
          remoteCursors={remoteCursors}
        />
      </div>
    </div>
  );
}