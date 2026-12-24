const test = require("node:test");
const assert = require("node:assert/strict");
const GameLogic = require("../../dist/domain/deck").default;

test("a win requires exactly four matching cards", () => {
  const game = new GameLogic();
  for (const size of [0, 1, 2, 3, 4, 5]) {
    assert.equal(
      game.verifyWin(Array(size).fill({ title: "apple" })),
      size === 4,
    );
  }
  assert.equal(
    game.verifyWin(["a", "a", "b", "a"].map((title) => ({ title }))),
    false,
  );
});

test("deal exhausts the deck and preserves all card identities", () => {
  const game = new GameLogic();
  const deck = game.createDeck(["apple", "banana", "orange", "mango"]);
  const ids = deck.map((card) => card.id).sort();
  assert.equal(new Set(ids).size, 16);
  game.shuffleDeck(deck);
  const hands = game.dealHands(deck, 4);
  assert.equal(deck.length, 0);
  assert.deepEqual(
    hands.map((hand) => hand.length),
    [4, 4, 4, 4],
  );
  assert.deepEqual(
    hands
      .flat()
      .map((card) => card.id)
      .sort(),
    ids,
  );
});
