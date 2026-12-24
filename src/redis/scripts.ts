export const roomUpdates = "parchi:v2:room-updates";
export const roomKey = (id: string) => `parchi:v2:${id}`;

/**
 * Reserve a seat and its entry receipt only if the room still matches the read.
 * Both writes and the notification happen atomically. A failed comparison or
 * an existing receipt must produce neither a new reservation nor a notification.
 */
export const RESERVE_SEAT = `
  if redis.call('EXISTS', KEYS[2]) == 1 then return 0 end
  if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  redis.call('SET', KEYS[2], ARGV[4], 'EX', ARGV[5])
  redis.call('PUBLISH', ARGV[6], ARGV[7])
  return 1`;

/**
 * Commit only if the stored room matches the original serialized state.
 * An empty next state deletes the room. An empty notification suppresses publish
 * for lease-only writes. Publishing stays in the same atomic operation as commit.
 */
export const COMMIT_ROOM = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  if ARGV[2] == '' then redis.call('DEL', KEYS[1])
  else redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3]) end
  if ARGV[5] ~= '' then redis.call('PUBLISH', ARGV[4], ARGV[5]) end
  return 1`;
