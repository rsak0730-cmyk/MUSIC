// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  generateRoomCode,
  isSafeText,
  isValidName,
  isValidRoomCode,
  normaliseRoomCode,
  parseClientMessage,
  parseMediaItem,
  parseYouTubeUrl,
  thumb,
} from '@shared/protocol';

describe('room codes', () => {
  it('generates readable codes without ambiguous glyphs', () => {
    for (let i = 0; i < 200; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(6);
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
      expect(code).not.toMatch(/[0O1IL]/);
    }
  });

  it('normalises user input', () => {
    expect(normaliseRoomCode(' ab-cd ef ')).toBe('ABCDEF');
    expect(normaliseRoomCode('xyz234')).toBe('XYZ234');
  });

  it('rejects codes outside the allowed shape', () => {
    // Spaces and dashes are removed first (people read codes aloud), so only
    // genuinely impossible codes are rejected.
    for (const bad of ['', 'ABC', 'ABCDEFGHI', 'ab#def']) {
      expect(isValidRoomCode(normaliseRoomCode(bad))).toBe(false);
    }
    expect(normaliseRoomCode('ABCDE O')).toBe('ABCDEO');
    expect(isValidRoomCode('ABCD')).toBe(true);
    expect(isValidRoomCode('ABCDEFGH')).toBe(true);
  });
});

describe('display names and text', () => {
  it('enforces length bounds after trimming', () => {
    expect(isValidName('   ')).toBe(false);
    expect(isValidName('Ada')).toBe(true);
    expect(isValidName('x'.repeat(24))).toBe(true);
    expect(isValidName('x'.repeat(25))).toBe(false);
  });

  it('rejects empty chat but accepts 240 characters', () => {
    expect(isSafeText('   ', 240)).toBe(false);
    expect(isSafeText('hey', 240)).toBe(true);
    expect(isSafeText('x'.repeat(241), 240)).toBe(false);
  });
});

describe('parseYouTubeUrl', () => {
  const id = 'dQw4w9WgXcQ';
  const cases = [
    id,
    `https://www.youtube.com/watch?v=${id}`,
    `https://youtube.com/watch?v=${id}&list=PL123&t=42s`,
    `https://youtu.be/${id}?si=abc`,
    `https://music.youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`,
    `https://www.youtube.com/embed/${id}`,
    `https://www.youtube.com/shorts/${id}`,
    `youtu.be/${id}`,
    `  https://youtu.be/${id}  `,
  ];

  it.each(cases)('parses %s', (input) => {
    const parsed = parseYouTubeUrl(input);
    expect(parsed?.videoId).toBe(id);
    expect(parsed?.thumbnail).toBe(thumb(id));
  });

  it('rejects non-YouTube and malformed input', () => {
    for (const bad of ['', 'hello world', 'https://vimeo.com/12345', 'https://youtube.com/watch?v=short', 'https://example.com/?v=dQw4w9WgXcQ']) {
      expect(parseYouTubeUrl(bad)).toBeNull();
    }
  });
});

describe('parseMediaItem', () => {
  it('fills sane defaults and clips long strings', () => {
    const item = parseMediaItem({ videoId: 'dQw4w9WgXcQ', title: 'x'.repeat(400) });
    expect(item?.videoId).toBe('dQw4w9WgXcQ');
    expect(item?.title.length).toBeLessThanOrEqual(160);
    expect(item?.artist).toBe('Unknown artist');
    expect(item?.durationMs).toBe(0);
    expect(item?.thumbnail).toBe(thumb('dQw4w9WgXcQ'));
  });

  it('rejects an invalid video id and a non-https thumbnail', () => {
    expect(parseMediaItem({ videoId: 'nope' })).toBeNull();
    const item = parseMediaItem({ videoId: 'dQw4w9WgXcQ', thumbnail: 'javascript:alert(1)' });
    expect(item?.thumbnail).toBe(thumb('dQw4w9WgXcQ'));
  });

  it('caps absurd durations', () => {
    const item = parseMediaItem({ videoId: 'dQw4w9WgXcQ', durationMs: 9e12 });
    expect(item?.durationMs).toBe(24 * 60 * 60 * 1000);
  });
});

describe('parseClientMessage', () => {
  it('accepts valid messages', () => {
    expect(parseClientMessage({ type: 'PING', t0: 5 })).toEqual({ type: 'PING', t0: 5 });
    expect(parseClientMessage({ type: 'JOIN_ROOM', code: 'ABCDEF', name: 'Ada' })).toMatchObject({
      type: 'JOIN_ROOM',
      name: 'Ada',
    });
    expect(parseClientMessage({ type: 'CONTROL', action: 'pause' })).toEqual({ type: 'CONTROL', action: 'pause' });
    expect(parseClientMessage({ type: 'SEEK', positionMs: 1234 })).toEqual({ type: 'SEEK', positionMs: 1234 });
  });

  it('rejects unknown types and malformed payloads', () => {
    for (const bad of [null, 42, 'PING', {}, { type: 'NOPE' }, { type: 'SEEK', positionMs: -1 }, { type: 'CONTROL', action: 'explode' }, { type: 'JOIN_ROOM', code: 7, name: 'A' }]) {
      expect(parseClientMessage(bad)).toBeNull();
    }
  });

  it('clamps seek positions to a day', () => {
    const parsed = parseClientMessage({ type: 'SEEK', positionMs: 1e12 });
    expect(parsed).toEqual({ type: 'SEEK', positionMs: 24 * 60 * 60 * 1000 });
  });

  it('drops non-integer queue indices', () => {
    expect(parseClientMessage({ type: 'QUEUE_MOVE', itemId: 'a', toIndex: 1.5 })).toBeNull();
    expect(parseClientMessage({ type: 'QUEUE_MOVE', itemId: 'a', toIndex: 1 })).toEqual({
      type: 'QUEUE_MOVE',
      itemId: 'a',
      toIndex: 1,
    });
  });
});

describe('live flag on media items', () => {
  it('carries an explicitly live item through the parser', () => {
    const item = parseMediaItem({
      id: 'm1', videoId: 'dQw4w9WgXcQ', title: 'Live', artist: 'A',
      thumbnail: '', durationMs: 0, addedById: 'x', addedByName: 'X', live: true,
    });
    expect(item?.live).toBe(true);
  });

  it('treats an item that does not mention it as not live', () => {
    // Every client written before this field sends no flag. Reading that as
    // "live" would stop drift correction for every older device.
    const item = parseMediaItem({
      id: 'm2', videoId: 'dQw4w9WgXcQ', title: 'VOD', artist: 'A',
      thumbnail: '', durationMs: 1000, addedById: 'x', addedByName: 'X',
    });
    expect(item?.live).toBeUndefined();
  });

  it('does not accept a truthy non-boolean as live', () => {
    const item = parseMediaItem({
      id: 'm3', videoId: 'dQw4w9WgXcQ', title: 'X', artist: 'A',
      thumbnail: '', durationMs: 1000, addedById: 'x', addedByName: 'X', live: 'yes',
    });
    expect(item?.live).toBeUndefined();
  });
});
