import { NextResponse } from 'next/server'
import { recordPaymentError } from '@/lib/payment-log'

// The browser reports what happened inside the PayPal popup (cancelled,
// SDK error, declined card), which the server otherwise never sees.
// Public endpoint, so it only accepts a fixed set of event types and only
// ever touches orders that are still pending (see recordPaymentError).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LABELS: Record<string, string> = {
  cancel: 'cancelled by customer (closed PayPal)',
  error: 'PayPal error in browser',
  declined: 'card/PayPal declined at capture',
  capture_failed: 'capture failed',
}

export async function POST(req: Request) {
  try {
    const { order_id, type, detail } = await req.json()
    if (typeof order_id !== 'string' || !UUID.test(order_id) || !LABELS[type]) {
      return NextResponse.json({ error: 'Bad request' }, { status: 400 })
    }
    const extra = typeof detail === 'string' && detail.trim() ? `: ${detail.trim().slice(0, 300)}` : ''
    await recordPaymentError(order_id, `${LABELS[type]}${extra}`)
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  }
}
