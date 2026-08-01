import './test-env-setup';

import { describe, it, expect } from 'vitest';
import { reorderIds } from '../../src/modules/orders/orders.service';

describe('reorderIds', () => {
  it('should move from beginning to end', () => {
    const ids = [1, 2, 3, 4, 5];
    const result = reorderIds(ids, 1, 4);
    expect(result).toEqual([2, 3, 4, 5, 1]);
  });

  it('should move from end to beginning', () => {
    const ids = [1, 2, 3, 4, 5];
    const result = reorderIds(ids, 5, 0);
    expect(result).toEqual([5, 1, 2, 3, 4]);
  });

  it('should move to middle', () => {
    const ids = [1, 2, 3, 4, 5];
    const result = reorderIds(ids, 1, 2);
    expect(result).toEqual([2, 3, 1, 4, 5]);
  });

  it('should clamp target index to array length', () => {
    const ids = [1, 2, 3];
    const result = reorderIds(ids, 1, 100);
    expect(result).toEqual([2, 3, 1]);
  });

  it('should clamp negative target index to 0', () => {
    const ids = [1, 2, 3];
    const result = reorderIds(ids, 3, -10);
    expect(result).toEqual([3, 1, 2]);
  });

  it('should not change single element list', () => {
    const ids = [1];
    const result = reorderIds(ids, 1, 0);
    expect(result).toEqual([1]);
  });

  it('should return unchanged list if moving id not found', () => {
    const ids = [1, 2, 3];
    const result = reorderIds(ids, 99, 1);
    expect(result).toEqual([1, 2, 3]);
  });

  it('should handle moving element to same position', () => {
    const ids = [1, 2, 3, 4];
    const result = reorderIds(ids, 2, 1);
    expect(result).toEqual([1, 2, 3, 4]);
  });
});
