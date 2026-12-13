import RedisManager from "@/handlers/redisManager";
import { GameError } from "@/utils/GameError";
import { ErrorHandler } from "@/utils/ErrorHandler";

interface Chit {
  title: string;
  id: string;
}

import Deck from '../deck';
export default class GameLogic extends Deck {
  constructor(private redisManager: RedisManager) { super(); }

  async startGame(roomId: string): Promise<void> {
    const players = await this.redisManager.getRoomPlayers(roomId);
    const titles = await this.redisManager.getTitles(roomId);
    await this.redisManager.setGameStatus(roomId, "inProgress");

    const deck = this.createDeck(titles);
    this.shuffleDeck(deck);
    const hands = this.dealHands(deck, players.length);
    // console.log("start game function", roomId);
    await this.redisManager.saveGameState(roomId, {
      players,
      hands,
      currentPlayerIndex: 0,
      gameStatus: "inProgress",
    });
  }

  async playCard(
    roomId: string,
    playerId: string,
    cardIndex: number,
  ): Promise<void> {
    try {
      const gameState = await this.redisManager.getGameState(roomId);

      if (gameState.gameStatus !== "inProgress") {
        throw new GameError("Game is not in progress");
      }

      const playerIndex = gameState.players.findIndex(
        (player) => player.id === playerId,
      );
      if (playerIndex !== gameState.currentPlayerIndex) {
        throw new GameError("Not your turn");
      }

      if (!Number.isInteger(cardIndex) || cardIndex < 0 || cardIndex >= gameState.hands[playerIndex].length) {
        throw new GameError("Invalid card index");
      }

      const card = gameState.hands[playerIndex][cardIndex];
      gameState.hands[playerIndex].splice(cardIndex, 1);

      const nextPlayerIndex =
        (gameState.currentPlayerIndex + 1) % gameState.players.length;
      gameState.hands[nextPlayerIndex].push(card);
      gameState.currentPlayerIndex = nextPlayerIndex;

      await this.redisManager.saveGameState(roomId, gameState);
    } catch (error) {
      throw ErrorHandler.handleError(
        error as Error,
        "GameLogic.playCard",
        playerId,
      );
    }
  }

  async claimWin(roomId: string, playerId: string): Promise<boolean> {
    const gameState = await this.redisManager.getGameState(roomId);
    const playerIndex = gameState.players.findIndex(
      (player) => player.id === playerId,
    );
    const hand = gameState.hands[playerIndex];

    if (gameState.gameStatus !== "inProgress" || gameState.winner || !hand) {
      throw new GameError("Cannot claim this round");
    }
    if (this.verifyWin(hand)) {
      gameState.gameStatus = "finished";
      gameState.winner = playerId;
      await this.redisManager.saveGameState(roomId, gameState);
      return true;
    }
    return false;
  }

}
