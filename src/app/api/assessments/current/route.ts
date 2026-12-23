import type { NextRequest } from 'next/server';
import { assessmentView } from '@/server/assessment/service';
import { apiError, json } from '@/server/http';
import { sessionUser } from '@/server/session';

export async function GET(request: NextRequest) {
  const userId = await sessionUser(request);
  if (!userId) return apiError(401, 'NO_SESSION', '请先开始测评。');

  const view = await assessmentView(userId);
  if (!view) return apiError(404, 'NOT_FOUND', '找不到测评。');
  return view.result ? json(view) : json({ assessment: view.assessment });
}
