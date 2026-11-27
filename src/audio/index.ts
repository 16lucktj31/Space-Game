/**
 * Audio API. STUB implementation — owned by the AUDIO & TUTORIAL agent, who replaces createAudio()
 * with real Web Audio synthesis. The interface (Sfx names + AudioApi) is lead-owned: keep it.
 */
export type Sfx =
  | 'click' | 'hover' | 'select' | 'open' | 'close' | 'error' | 'notify'
  | 'move' | 'claim' | 'end_turn' | 'new_turn' | 'build_done' | 'research_done' | 'enemy_spotted'
  | 'laser' | 'railgun' | 'missile' | 'fighter' | 'explosion' | 'shield_hit' | 'armour_hit' | 'hull_hit' | 'miss' | 'intercept'
  | 'battle_start' | 'victory' | 'defeat';

export type MusicMode = 'menu' | 'map' | 'battle';

export interface AudioApi {
  /** Play a one-shot sound effect. Safe to call before any user gesture (it is simply dropped). */
  play(sfx: Sfx, opts?: { volume?: number }): void;
  /** Start / crossfade the generated ambient soundtrack for this mode. */
  setMusic(mode: MusicMode | null): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  /** 0..1 each; persisted in localStorage */
  setVolumes(sfx: number, music: number): void;
  getVolumes(): { sfx: number; music: number };
}

export function createAudio(): AudioApi {
  let muted = false;
  return {
    play() {}, setMusic() {}, setMuted(m) { muted = m; }, isMuted: () => muted,
    setVolumes() {}, getVolumes: () => ({ sfx: 0.7, music: 0.4 }),
  };
}
