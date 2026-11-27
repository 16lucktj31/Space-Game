/** Entry point (lead-owned): build the shell, plug in every UI module, show the main menu. */
import '@fontsource/orbitron/500.css';
import '@fontsource/orbitron/700.css';
import '@fontsource/exo-2/400.css';
import '@fontsource/exo-2/600.css';
import './ui/theme.css';
import { createUI } from './ui/app';
import { initBattleScreen } from './ui/battle';
import { initHud } from './ui/hud';
import { initMapView } from './ui/map';
import { initScreens } from './ui/screens';
import { initTutorial } from './ui/tutorial';

const ui = createUI(document.getElementById('app')!);
initMapView(ui);
initHud(ui);
initBattleScreen(ui);
initScreens(ui);
initTutorial(ui);
ui.audio.setMusic('menu');
ui.openScreen('menu');

// handy for debugging from the browser console
(window as any).ui = ui;
