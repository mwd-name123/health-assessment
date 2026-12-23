import { NextResponse } from 'next/server';

export function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

export function apiError(status: number, code: string, message: string) {
  return json({ error: { code, message } }, status);
}
