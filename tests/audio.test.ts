import { describe, expect, it } from 'vitest';
import { createAudio } from '../src/audio';
import { SFX_NAMES } from '../src/audio/sfx';

/** Smoke test: in Node there is no AudioContext, so the API must work silently. */
describe('audio (no Web Audio available)', () => {
  it('never throws and tracks settings', () => {
    const audio = createAudio();
    expect(SFX_NAMES.length).toBe(27);
    for (const name of SFX_NAMES) audio.play(name);
    audio.play('click', { volume: 0.5 });
    audio.setMusic('menu');
    audio.setMusic('map');
    audio.setMusic('battle');
    audio.setMusic(null);

    expect(audio.getVolumes()).toEqual({ sfx: 0.7, music: 0.35 });
    audio.setVolumes(2, -1);
    expect(audio.getVolumes()).toEqual({ sfx: 1, music: 0 });
    audio.setVolumes(Number.NaN, 0.5);
    expect(audio.getVolumes()).toEqual({ sfx: 1, music: 0.5 });

    expect(audio.isMuted()).toBe(false);
    audio.setMuted(true);
    expect(audio.isMuted()).toBe(true);
  });
});
