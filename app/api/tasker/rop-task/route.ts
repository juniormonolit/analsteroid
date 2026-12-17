// «Задача РОПу» (отзыв руководителей 17.12): GET — кому можно поставить (и можно ли вообще), POST — поставить.
// Движок — features/tasker/engine/ropTask.ts (права: «широкий постановщик» с правом ставить задачи — проверяет он).
import { NextRequest, NextResponse } from 'next/server';
import { taskerAuth } from '@/features/tasker/engine/http';
import { errorResponse } from '@/features/tasker/engine/config';
import { createRopTask, ropTaskOptions } from '@/features/tasker/engine/ropTask';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET() {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await ropTaskOptions(auth.session, auth.scope), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: NextRequest) {
  const auth = await taskerAuth();
  if (auth instanceof Response) return auth;
  try {
    return NextResponse.json(await createRopTask(auth.session, auth.scope, await req.json().catch(() => null)), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return errorResponse(e);
  }
}
