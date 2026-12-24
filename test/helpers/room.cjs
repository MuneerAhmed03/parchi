const { resume, until } = require("./player.cjs");

async function playingRoom(lab, instances) {
  const players = [];
  let roomId;
  for (const [index, name] of ["Alice", "Bob", "Charlie", "David"].entries()) {
    // Entry HTTP and the resumed socket deliberately use different replicas.
    const session = await lab.enter(
      instances[(index + 1) % instances.length],
      name,
      roomId,
    );
    roomId = session.roomId;
    players.push(
      await resume(lab, instances[index % instances.length], session),
    );
  }
  await until(() =>
    players.every(
      (player) =>
        player.state.players.length === 4 &&
        player.state.players.every((seat) => seat.isConnected),
    ),
  );
  for (const [index, player] of players.entries())
    player.act({ type: "submit_title", title: `Title ${index}` });
  await until(() =>
    players.every((player) => player.state.phase === "playing"),
  );
  return { players, roomId };
}

async function matchingHands(instance, roomId, players) {
  const prepared = await instance.store.update(roomId, (room) => {
    const cards = room.players.flatMap((seat) => seat.hand);
    for (const seat of room.players)
      seat.hand = cards.filter((card) => card.title === seat.title);
    room.version++;
  });
  await until(() =>
    players.every((player) => player.state.version === prepared.version),
  );
  return prepared;
}

module.exports = { playingRoom, matchingHands };
