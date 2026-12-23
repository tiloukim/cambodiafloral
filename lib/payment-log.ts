import { createServiceClient } from '@/lib/supabase/server'

/**
 * Record why a payment attempt failed on the order, so a stuck 'pending'
 * order explains itself in the admin. Non-fatal by design: if the columns
 * don't exist yet (supabase/payment_attempts.sql not run) we only log.
 * Never overwrites a confirmed order.
 */
export async function recordPaymentError(orderId: string, reason: string) {
  const message = reason.slice(0, 500)
  console.error('[PayPal] payment failed for order', orderId, '-', message)
  try {
    const supabase = createServiceClient()
    const { error } = await supabase
      .from('cf_orders')
      .update({ payment_error: message, payment_error_at: new Date().toISOString() })
      .eq('id', orderId)
      .eq('status', 'pending')
    if (error) {
      console.error('[PayPal] could not record payment error (run supabase/payment_attempts.sql):', error.message)
    }
  } catch (err) {
    console.error('[PayPal] could not record payment error:', err)
  }
}

/** Turn a PayPal API error body into a short, readable reason. */
export function describePayPalError(data: unknown): string {
  const d = data as { name?: string; message?: string; details?: { issue?: string; description?: string }[]; status?: string }
  const issue = d?.details?.[0]
  if (issue?.issue) return `${issue.issue}${issue.description ? `: ${issue.description}` : ''}`
  if (d?.name) return `${d.name}${d.message ? `: ${d.message}` : ''}`
  if (d?.status) return `PayPal returned status ${d.status}`
  return 'unknown PayPal error'
}
