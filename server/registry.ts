import { LIMITS, generateRoomCode, isValidRoomCode, normaliseRoomCode } from '../shared/protocol.ts';
import { Room, type MemberInput, type RoomDeps } from './room.ts';

export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();
  private readonly deps: RoomDeps;

  constructor(deps: Partial<RoomDeps> = {}) {
    let counter = 0;
    this.deps = {
      now: deps.now ?? Date.now,
      token: deps.token ?? (() => `h${Math.random().toString(36).slice(2)}${(counter++).toString(36)}`),
      id: deps.id,
    };
  }

  get count(): number {
    return this.rooms.size;
  }

  get peerCount(): number {
    let n = 0;
    for (const room of this.rooms.values()) n += room.size;
    return n;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(normaliseRoomCode(code));
  }

  create(host: MemberInput, preferredCode?: string): { room: Room } | { error: 'invalid_code' | 'server_busy' } {
    let code: string | null = null;

    if (preferredCode) {
      const wanted = normaliseRoomCode(preferredCode);
      if (!isValidRoomCode(wanted)) return { error: 'invalid_code' };
      if (this.rooms.has(wanted)) return { error: 'server_busy' };
      code = wanted;
    } else {
      for (let attempt = 0; attempt < 50 && !code; attempt++) {
        const candidate = generateRoomCode();
        if (!this.rooms.has(candidate)) code = candidate;
      }
      if (!code) return { error: 'server_busy' };
    }

    const room = new Room(code, host, this.deps);
    this.rooms.set(code, room);
    return { room };
  }

  delete(code: string): void {
    this.rooms.delete(normaliseRoomCode(code));
  }

  /** Drop rooms that have been empty or untouched beyond the TTL. */
  sweep(now = this.deps.now()): string[] {
    const removed: string[] = [];
    for (const [code, room] of this.rooms) {
      if (now - room.idleSince > LIMITS.roomIdleTtlMs) {
        this.rooms.delete(code);
        removed.push(code);
      }
    }
    return removed;
  }

  list(): Room[] {
    return [...this.rooms.values()];
  }
}
