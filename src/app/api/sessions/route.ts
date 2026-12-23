import type { NextRequest } from 'next/server';
import { assessmentView, currentAssessment } from '@/server/assessment/service';
import { apiError, json } from '@/server/http';
import { createSession, sessionCookie, sessionLifetimeSeconds, sessionUser } from '@/server/session';

export async function POST(request: NextRequest) {
  const userId = await sessionUser(request);
  if (userId) {
    const view = await assessmentView(userId);
    if (!view) return apiError(404, 'NOT_FOUND', '找不到测评。');
    return view.result ? json(view) : json({ assessment: view.assessment });
  }

  const session = await createSession();
  const assessment = await currentAssessment(session.userId);
  const response = json({ assessment }, 201);
  response.cookies.set(sessionCookie, session.token, {
    httpOnly: true,
    secure: request.nextUrl.protocol === 'https:' || process.env.SESSION_COOKIE_SECURE === 'true',
    sameSite: 'lax',
    path: '/',
    maxAge: sessionLifetimeSeconds,
  });
  return response;
}
