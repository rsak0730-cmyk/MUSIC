import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClientMessage,
  MediaItem,
  Peer,
  RoomSnapshot,
  ServerMessage,
  SyncFrame,
} from '@shared/protocol';
import type { ClockEstimate } from '@shared/sync';
import { RoomSocket, type ConnectionState } from '@/lib/socket';

export interface ReactionBurst {
  key: string;
  emoji: string;
  authorName: string;
  ts: number;
}

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'error';
  message: string;
}

export interface RoomApi {
  connection: ConnectionState;
  clientId: string | null;
  snapshot: RoomSnapshot | null;
  role: 'host' | 'member' | null;
  frame: SyncFrame | null;
  clock: ClockEstimate;
  peers: Peer[];
  reactions: ReactionBurst[];
  toasts: Toast[];
  send: (message: ClientMessage) => boolean;
  serverNow: () => number;
  setServerUrl: (url: string | null) => void;
  toast: (message: string, kind?: Toast['kind']) => void;
  dismissToast: (id: string) => void;
}

const MAX_REACTIONS = 20;

/**
 * Owns the socket, the room snapshot and the latest sync frame.
 *
 * Sync frames are applied by timestamp, not arrival order: a frame that refers
 * to an older server time than one already applied is discarded. This is what
 * stops the "host seeks, member jumps twice" jitter the previous client had.
 */
export function useRoom(serverUrl: string | null): RoomApi {
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [clientId, setClientId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RoomSnapshot | null>(null);
  const [frame, setFrame] = useState<SyncFrame | null>(null);
  const [clock, setClock] = useState<ClockEstimate>({ offsetMs: 0, rttMs: 0 });
  const [reactions, setReactions] = useState<ReactionBurst[]>([]);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const socketRef = useRef<RoomSocket | null>(null);
  const frameAnchorRef = useRef<number>(-Infinity);
  const roomRef = useRef<string | null>(null);

  const pushToast = useCallback((message: string, kind: Toast['kind'] = 'info') => {
    const id = Math.random().toString(36).slice(2);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleMessage = useCallback(
    (message: ServerMessage) => {
      switch (message.type) {
        case 'WELCOME':
          setClientId(message.clientId);
          return;
        case 'ROOM_STATE': {
          roomRef.current = message.room.code;
          setSnapshot(message.room);
          if (!message.room.nowPlaying) setFrame(null);
          return;
        }
        case 'PEER_LIST':
          setSnapshot((prev) => (prev ? { ...prev, peers: message.peers } : prev));
          for (const peer of message.peers) {
            if (peer.role === 'host') {
              setSnapshot((prev) => (prev ? { ...prev, hostId: peer.id } : prev));
            }
          }
          return;
        case 'NOW_PLAYING':
          setSnapshot((prev) => (prev ? { ...prev, nowPlaying: message.nowPlaying } : prev));
          return;
        case 'QUEUE_UPDATED':
          setSnapshot((prev) => (prev ? { ...prev, queue: message.queue } : prev));
          return;
        case 'SYNC': {
          const incoming = message.frame;
          // Drop stale frames: serverTime is the anchor, not delivery order.
          if (incoming.serverTime < frameAnchorRef.current - 0.5) return;
          frameAnchorRef.current = incoming.serverTime;
          setFrame(incoming);
          setSnapshot((prev) =>
            prev && prev.nowPlaying && prev.nowPlaying.item.id !== incoming.itemId
              ? { ...prev }
              : prev
              ? {
                  ...prev,
                  nowPlaying: prev.nowPlaying
                    ? {
                        ...prev.nowPlaying,
                        playing: incoming.playing,
                        positionMs: incoming.positionMs,
                        anchorServerTime: incoming.serverTime,
                      }
                    : prev.nowPlaying,
                }
              : prev,
          );
          return;
        }
        case 'CHAT':
          setSnapshot((prev) =>
            prev ? { ...prev, chat: [...prev.chat, message.message].slice(-60) } : prev,
          );
          return;
        case 'REACTION': {
          const burst: ReactionBurst = {
            key: message.id,
            emoji: message.emoji,
            authorName: message.authorName,
            ts: message.ts,
          };
          setReactions((prev) => [...prev.slice(-(MAX_REACTIONS - 1)), burst]);
          window.setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.key !== burst.key));
          }, 3800);
          return;
        }
        case 'HOST_CHANGED':
          setSnapshot(message.room);
          pushToast(`${message.room.peers.find((p) => p.id === message.hostId)?.name ?? 'A member'} is now hosting`, 'info');
          return;
        case 'ROOM_CLOSED':
          setSnapshot(null);
          setFrame(null);
          roomRef.current = null;
          pushToast(
            message.reason === 'host_closed'
              ? 'The host closed the room'
              : message.reason === 'expired'
              ? 'The room expired'
              : 'Room closed',
            'error',
          );
          return;
        case 'ERROR':
          pushToast(humaniseError(message.code), 'error');
          return;
        default:
          return;
      }
    },
    [pushToast],
  );

  useEffect(() => {
    const socket = new RoomSocket({
      url: serverUrl,
      onMessage: handleMessage,
      // Socket callbacks fire outside React's event system (WebSocket events),
      // so the state update must be wrapped in act() to be observable in tests
      // and flushed before the next paint in React 19.
      onState: (state) => {
        if (typeof window !== 'undefined' && '__act' in window) {
          (window as unknown as { __act: (fn: () => void) => void }).__act(() => setConnection(state));
        } else {
          setConnection(state);
        }
      },
      onClock: (estimate) => setClock({ offsetMs: estimate.offsetMs, rttMs: estimate.rttMs }),
    });
    socketRef.current = socket;
    socket.connect();
    return () => {
      socket.close();
      socketRef.current = null;
    };
  }, [serverUrl, handleMessage]);

  const send = useCallback((message: ClientMessage): boolean => {
    const sent = socketRef.current?.send(message) ?? false;
    return sent;
  }, []);

  const serverNow = useCallback(() => Date.now() + (socketRef.current?.clock.offsetMs ?? 0), []);

  const setServerUrl = useCallback((url: string | null) => {
    const socket = socketRef.current;
    if (!socket) return;
    socket.setUrl(url ?? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`);
  }, []);

  const role = useMemo(() => {
    if (!snapshot || !clientId) return null;
    return snapshot.hostId === clientId ? 'host' : 'member';
  }, [snapshot, clientId]);

  const peers = useMemo(() => snapshot?.peers ?? [], [snapshot]);

  return {
    connection,
    clientId,
    snapshot,
    role,
    frame,
    clock,
    peers,
    reactions,
    toasts,
    send,
    serverNow,
    setServerUrl,
    toast: pushToast,
    dismissToast,
  };
}

export function humaniseError(code: string): string {
  switch (code) {
    case 'room_not_found':
      return 'That room does not exist (or the host left)';
    case 'room_full':
      return 'That room is full';
    case 'already_in_room':
      return 'You are already in a room';
    case 'not_host':
      return 'Only the host can control playback';
    case 'rate_limited':
      return 'Slow down a moment';
    case 'invalid_code':
      return 'That room code is not valid';
    case 'invalid_payload':
      return 'That request was not valid';
    case 'server_busy':
      return 'The server is busy — try again';
    default:
      return 'Something went wrong';
  }
}

export type { MediaItem };
