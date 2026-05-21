import { useRef, useEffect, useState, useCallback } from 'react';
import { Game } from './Game';
import type { GameState } from './Game';
import { HUD } from '../components/hud/HUD';
import { MenuScreen } from '../components/hud/MenuScreen';

export function GameCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [gameStarted, setGameStarted] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  const startGame = useCallback(async () => {
    if (!canvasRef.current) return;
    const game = new Game(canvasRef.current);
    gameRef.current = game;

    game.onStateChange((state) => {
      setGameState(state);
    });

    await game.init();
    setGameStarted(true);
    setIsPaused(false);

    // Click to start pointer lock
    canvasRef.current.addEventListener('click', () => {
      if (!document.pointerLockElement) {
        canvasRef.current?.requestPointerLock();
      }
      game.onClick();
    });
  }, []);

  // Pause on ESC
  useEffect(() => {
    const onPointerLockChange = () => {
      const locked = !!document.pointerLockElement;
      setIsPaused(gameStarted && !locked);
    };
    document.addEventListener('pointerlockchange', onPointerLockChange);
    return () => document.removeEventListener('pointerlockchange', onPointerLockChange);
  }, [gameStarted]);

  // Resume
  const resumeGame = useCallback(() => {
    canvasRef.current?.requestPointerLock();
    setIsPaused(false);
  }, []);

  // Cleanup
  useEffect(() => {
    return () => {
      gameRef.current?.destroy();
    };
  }, []);

  return (
    <div className="relative w-full h-full overflow-hidden bg-black">
      <canvas
        ref={canvasRef}
        className="absolute inset-0 w-full h-full cursor-crosshair"
      />

      {!gameStarted && (
        <MenuScreen onStart={startGame} />
      )}

      {gameStarted && gameState && !isPaused && (
        <HUD state={gameState} />
      )}

      {isPaused && gameState && (
        <div className="absolute inset-0 bg-black/70 flex items-center justify-center z-20">
          <div className="text-center">
            <h2 className="text-4xl font-bold text-white mb-6 tracking-wider">PAUSED</h2>
            <button
              onClick={resumeGame}
              className="px-8 py-3 bg-green-600 hover:bg-green-500 text-white font-bold rounded-lg transition-colors"
            >
              Resume
            </button>
            <p className="text-gray-400 text-sm mt-4">Click to resume game</p>
          </div>
        </div>
      )}
    </div>
  );
}
