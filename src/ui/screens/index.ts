/** SCREENS — registers the full-screen 'research', 'designer' and 'diplomacy' screens. */
import type { UI } from '../app';
import { createDesignerScreen } from './designer';
import { createDiplomacyScreen } from './diplomacy';
import { createResearchScreen } from './research';

export function initScreens(ui: UI): void {
  ui.registerScreen('research', createResearchScreen(ui));
  ui.registerScreen('designer', createDesignerScreen(ui));
  ui.registerScreen('diplomacy', createDiplomacyScreen(ui));
}
