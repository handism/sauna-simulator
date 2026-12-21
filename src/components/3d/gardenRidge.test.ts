import { describe, expect, it } from 'vitest';
import { RIDGE_CROWN, ridgeTreeline } from './gardenRidge';

describe('ridgeTreeline', () => {
  const sample = (layer: number) => {
    const values: number[] = [];
    for (let along = 0; along < 2000; along += 0.25) values.push(ridgeTreeline(along, layer));
    return values;
  };

  it('stays non-negative and reaches the crown height', () => {
    const values = sample(0);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeGreaterThan(RIDGE_CROWN.height * 0.9);
  });

  it('keeps gaps in the woods', () => {
    expect(sample(0).filter((v) => v === 0).length).toBeGreaterThan(0);
  });

  it('grows taller on farther layers so the crest keeps its angular size', () => {
    expect(Math.max(...sample(2))).toBeGreaterThan(Math.max(...sample(0)));
  });
});
