import { NextRequest, NextResponse } from 'next/server';
import { getRequestId, withRequestId } from '@/lib/request-id';
import { errorResponse, requireCronSecret } from '@/lib/rbac';
import { writeAudit } from '@/lib/audit';
import { runDailyAnalysis } from '@/lib/analysis/run';

export const runtime = 'nodejs';
export const maxDuration = 300;

async function handle(req: NextRequest): Promise<NextResponse> {
  try {
    await requireCronSecret(req);

    let force = false;
    if (req.method === 'POST') {
      try {
        const body = await req.json() as { force?: boolean };
        force = body?.force === true;
      } catch {
        force = false;
      }
    }

    const result = await runDailyAnalysis({ force });
    await writeAudit({
      // Scheduled runs have no human actor; attribute them explicitly to the
      // system cron trigger so audit consumers can distinguish automated
      // ingestion from superadmin-initiated runs (§5 cron audit attribution).
      actorId: null,
      action: 'analysis.run',
      targetType: 'analysis_run',
      targetId: result.runId,
      metadata: {
        actorType: 'system',
        actor: 'system:cron',
        source: 'cron',
        force,
        status: result.status,
        fixturesAnalyzed: result.fixturesAnalyzed,
        picksGenerated: result.picksGenerated,
        alreadyRunning: result.alreadyRunning,
        blockedReason: result.blockedReason,
        errorCount: result.errors?.length ?? 0,
        trigger: 'cron',
        method: req.method,
        requestId: getRequestId(req),
      },
    });

    return withRequestId(req, NextResponse.json({
      runId: result.runId,
      status: result.status,
      fixturesAnalyzed: result.fixturesAnalyzed,
      picksGenerated: result.picksGenerated,
      alreadyRunning: result.alreadyRunning ?? false,
      blockedReason: result.blockedReason,
      requestId: getRequestId(req),
    }));
  } catch (err) {
    return withRequestId(req, errorResponse(err));
  }
}

export async function GET(req: NextRequest) {
  return handle(req);
}

export async function POST(req: NextRequest) {
  return handle(req);
}
