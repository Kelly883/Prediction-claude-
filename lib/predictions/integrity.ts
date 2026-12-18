/**
 * Prediction integrity rules: once a prediction is published its content is
 * frozen, and once settled its outcome cannot be rewritten. This protects
 * the public track record from silent history editing.
 */
export interface PredictionState {
  status: string;
  outcome: string;
}

export interface PredictionUpdate {
  title?: unknown;
  bookingCode?: unknown;
  items?: unknown;
  status?: string;
  outcome?: string;
  [key: string]: unknown;
}

export function assertPredictionUpdateAllowed(post: PredictionState, dto: PredictionUpdate): void {
  const settled = ['won', 'lost', 'void'].includes(post.outcome) || post.status === 'archived';
  if (settled) {
    throw new Error('Settled predictions are immutable and cannot be edited or re-settled');
  }
  if (post.status === 'published') {
    if (dto.items !== undefined || dto.bookingCode !== undefined || dto.title !== undefined) {
      throw new Error('Published prediction content (title, booking code, items) is frozen');
    }
    if (dto.status !== undefined && dto.status !== 'published' && dto.status !== 'archived') {
      throw new Error(`Cannot move a published prediction back to ${dto.status}`);
    }
  }
  if (dto.outcome !== undefined && dto.outcome !== 'pending') {
    if (post.outcome !== 'pending') {
      throw new Error('Prediction outcome has already been settled');
    }
    if (post.status !== 'published') {
      throw new Error('Only published predictions can be settled');
    }
  }
}

export function assertPublishable(post: PredictionState | null): void {
  if (!post) throw new Error('Not found');
  if (post.status === 'archived' || ['won', 'lost', 'void'].includes(post.outcome)) {
    throw new Error('Settled/archived predictions cannot be re-published');
  }
  if (post.status !== 'draft' && post.status !== 'scheduled') {
    throw new Error(`Prediction in status ${post.status} cannot be published`);
  }
}

/**
 * Archive statistics policy: win rate denominator is won+lost only.
 * Void predictions are visible in history and counted separately; they
 * neither inflate nor deflate the success rate.
 */
export function archiveStats(won: number, lost: number, voidCount: number) {
  const settled = won + lost;
  return {
    total: settled + voidCount,
    won,
    lost,
    void: voidCount,
    winRate: settled ? Math.round((won / settled) * 100) : 0,
  };
}
