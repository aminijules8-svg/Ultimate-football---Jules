import { runIntroSequence } from './ui/intro.js';

window.addEventListener('DOMContentLoaded', () => {
  runIntroSequence(() => {
    console.log('FC26 Intro completed. Starting game...');
    import('./game.js');
  });
});