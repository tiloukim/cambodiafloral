'use client'

import { useState, useEffect, useRef, useCallback, Suspense } from 'react'
import Script from 'next/script'
import { useRouter, useSearchParams } from 'next/navigation'
import Navbar from '@/components/Navbar'
import Footer from '@/components/Footer'
import { useAuth } from '@/lib/auth-context'
import { useCart } from '@/lib/cart-context'
import { SOURCES } from '@/lib/attribution'
import { getAttribution } from '@/lib/tracking'
import {
  shopToday, formatShopDate, earliestDeliveryDate, isPastSameDayCutoff,
  shopTimeLabel, SHOP_TIME_ZONE_LABEL, SAME_DAY_CUTOFF_LABEL,
} from '@/lib/timezone'

const DELIVERY_FEE = 5
const FREE_DELIVERY_THRESHOLD = 100
const CITIES = ['Phnom Penh']

/** Tell the server why a payment attempt ended, so the pending order explains itself. Fire-and-forget. */
function reportPaymentEvent(orderId: string | null | undefined, type: 'cancel' | 'error', detail?: string) {
  if (!orderId) return
  fetch('/api/paypal/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ order_id: orderId, type, detail }),
    keepalive: true,
  }).catch(() => { /* logging must never disturb checkout */ })
}

export default function CheckoutPage() {
  return (
    <Suspense>
      <CheckoutContent />
    </Suspense>
  )
}

function CheckoutContent() {
  const router = useRouter()
  const { customer } = useAuth()
  const { items, total, clearCart } = useCart()
  const deliveryFee = total >= FREE_DELIVERY_THRESHOLD ? 0 : DELIVERY_FEE

  const [senderName, setSenderName] = useState(customer?.name || '')
  const [senderEmail, setSenderEmail] = useState(customer?.email || '')
  const [senderPhone, setSenderPhone] = useState(customer?.phone || '')
  const [senderCountry, setSenderCountry] = useState(customer?.country || '')

  const [recipientName, setRecipientName] = useState('')
  const [recipientPhone, setRecipientPhone] = useState('')
  const [recipientAddress, setRecipientAddress] = useState('')
  const [recipientCity, setRecipientCity] = useState('Phnom Penh')

  const [deliveryDate, setDeliveryDate] = useState('')
  const [deliveryTime, setDeliveryTime] = useState('')
  const [heardFrom, setHeardFrom] = useState('')
  const [heardFromDetail, setHeardFromDetail] = useState('')

  // Earliest selectable delivery date, resolved in Phnom Penh rather than the
  // sender's timezone: a US sender ordering Monday afternoon is already into
  // Tuesday at the shop. After the 2PM Cambodia cutoff the florist can no
  // longer deliver the same day, so the earliest offered is tomorrow.
  const [shopTodayDate, setShopTodayDate] = useState('')
  const [earliestDate, setEarliestDate] = useState('')
  const [pastCutoff, setPastCutoff] = useState(false)
  const [shopClock, setShopClock] = useState('')
  useEffect(() => {
    const sync = () => {
      setShopTodayDate(shopToday())
      setEarliestDate(earliestDeliveryDate())
      setPastCutoff(isPastSameDayCutoff())
      setShopClock(shopTimeLabel())
    }
    sync()
    // Keep it honest if the page sits open across the cutoff.
    const t = setInterval(sync, 60000)
    return () => clearInterval(t)
  }, [])

  // Drop a date that the cutoff has just put out of reach.
  useEffect(() => {
    if (earliestDate && deliveryDate && deliveryDate < earliestDate) setDeliveryDate('')
  }, [earliestDate, deliveryDate])
  const [cardMessage, setCardMessage] = useState('')

  const [promoInput, setPromoInput] = useState('')
  const [promo, setPromo] = useState<{ code: string; discount: number; freeDelivery: boolean; label: string } | null>(null)
  const [promoError, setPromoError] = useState('')
  const [promoLoading, setPromoLoading] = useState(false)

  const discount = promo?.discount || 0
  const effectiveDelivery = promo?.freeDelivery ? 0 : deliveryFee
  const grandTotal = Math.max(0, total - discount + effectiveDelivery)

  // A reward earned by answering both questions is attached to the account, so
  // pull it in automatically — the customer shouldn't have to find an email.
  const [autoReward, setAutoReward] = useState(false)
  useEffect(() => {
    if (promo) return
    let cancelled = false
    fetch('/api/promo/reward')
      .then(r => r.json())
      .then(d => {
        if (cancelled || !d.reward) return
        return fetch('/api/promo/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: d.reward.code, subtotal: total, delivery_fee: deliveryFee }),
        })
          .then(r => r.json())
          .then(v => {
            if (cancelled || !v.ok) return
            setPromo({ code: v.code, discount: v.discount, freeDelivery: v.freeDelivery, label: v.label })
            setAutoReward(true)
          })
      })
      .catch(() => {})
    return () => { cancelled = true }
    // Re-checks when the cart total changes, since the discount depends on it.
  }, [total, deliveryFee, promo])

  const applyPromo = async () => {
    const code = promoInput.trim()
    if (!code) return
    setPromoLoading(true)
    setPromoError('')
    try {
      const res = await fetch('/api/promo/validate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, subtotal: total, email: senderEmail }),
      })
      const data = await res.json()
      if (data.valid) {
        setPromo({ code: data.code, discount: data.discount, freeDelivery: data.freeDelivery, label: data.label })
      } else {
        setPromo(null)
        setPromoError(data.error || 'Invalid promo code')
      }
    } catch {
      setPromoError('Could not validate code')
    }
    setPromoLoading(false)
  }

  const removePromo = () => {
    setPromo(null)
    setPromoInput('')
    setPromoError('')
    setAutoReward(false)
  }

  const searchParams = useSearchParams()
  const [error, setError] = useState(searchParams.get('cancelled') ? 'Payment was cancelled. You can try again.' : '')
  const [submitting, setSubmitting] = useState(false)
  const [paypalReady, setPaypalReady] = useState(false)
  const paypalRef = useRef<HTMLDivElement>(null)
  const paypalRendered = useRef(false)

  // Use refs so PayPal callbacks always read latest values (avoids stale closure)
  const formRef = useRef({
    senderName, senderEmail, senderPhone, senderCountry,
    recipientName, recipientPhone, recipientAddress, recipientCity,
    deliveryDate, deliveryTime, cardMessage, items,
    heardFrom, heardFromDetail,
    promoCode: promo?.code || null,
  })
  formRef.current = {
    senderName, senderEmail, senderPhone, senderCountry,
    recipientName, recipientPhone, recipientAddress, recipientCity,
    deliveryDate, deliveryTime, cardMessage, items,
    heardFrom, heardFromDetail,
    promoCode: promo?.code || null,
  }

  const clearCartRef = useRef(clearCart)
  clearCartRef.current = clearCart

  // Render PayPal buttons once when SDK is ready
  useEffect(() => {
    if (!paypalReady || !paypalRef.current || paypalRendered.current) return
    if (typeof window === 'undefined' || !(window as unknown as Record<string, unknown>).paypal) return

    paypalRendered.current = true
    const paypal = (window as unknown as Record<string, unknown>).paypal as {
      Buttons: (config: Record<string, unknown>) => { render: (el: HTMLElement) => void }
    }

    paypal.Buttons({
      style: {
        layout: 'vertical',
        color: 'gold',
        shape: 'rect',
        label: 'paypal',
        height: 50,
      },
      createOrder: async () => {
        // Forget the previous attempt so errors below aren't logged against it
        paypalRef.current?.removeAttribute('data-order-id')
        const f = formRef.current
        // Validate
        if (!f.senderName || !f.senderEmail || !f.recipientName || !f.recipientPhone || !f.recipientAddress || !f.recipientCity) {
          setError('Please fill in all required fields')
          throw new Error('Validation failed')
        }
        if (f.items.length === 0) {
          setError('Your cart is empty')
          throw new Error('Validation failed')
        }
        setError('')
        setSubmitting(true)

        const orderBody = {
          sender_name: f.senderName,
          sender_email: f.senderEmail,
          sender_phone: f.senderPhone,
          sender_country: f.senderCountry,
          recipient_name: f.recipientName,
          recipient_phone: f.recipientPhone,
          recipient_address: f.recipientAddress,
          recipient_city: f.recipientCity,
          delivery_date: f.deliveryDate || null,
          delivery_time: f.deliveryTime || null,
          heard_from: f.heardFrom || null,
          attribution: getAttribution(),
          heard_from_detail: f.heardFrom === 'other' ? (f.heardFromDetail || null) : null,
          card_message: f.cardMessage || null,
          promo_code: f.promoCode,
          payment_method: 'paypal',
          items: f.items.map(i => ({
            product_id: i.id,
            sku: i.sku || null,
            title: i.title,
            price: i.price,
            quantity: i.qty,
            image_url: i.img,
          })),
        }

        // Create order in our DB
        const res = await fetch('/api/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(orderBody),
        })

        if (!res.ok) {
          const data = await res.json()
          setError(data.error || 'Failed to create order')
          setSubmitting(false)
          throw new Error('Order creation failed')
        }

        const { order_id, total: orderTotal } = await res.json()

        // Create PayPal order
        const ppRes = await fetch('/api/paypal/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id, total: orderTotal }),
        })

        if (!ppRes.ok) {
          const ppErr = await ppRes.json()
          setError(ppErr.error || 'Failed to create PayPal payment')
          setSubmitting(false)
          throw new Error(ppErr.error || 'PayPal order creation failed')
        }

        const ppData = await ppRes.json()
        paypalRef.current?.setAttribute('data-order-id', order_id)
        return ppData.id
      },
      onApprove: async (data: { orderID: string }, actions: { restart?: () => Promise<void> }) => {
        const orderId = paypalRef.current?.getAttribute('data-order-id')

        const res = await fetch('/api/paypal/capture', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paypal_order_id: data.orderID, order_id: orderId }),
        })

        if (res.ok) {
          clearCartRef.current()
          router.push(`/checkout/success?order=${orderId}`)
          return
        }

        const body = await res.json().catch(() => ({}))
        // Card or PayPal balance refused: PayPal's recommended recovery is to
        // reopen the popup so the customer can pick another way to pay.
        if (body.declined && actions?.restart) {
          setError('Your payment method was declined. Please choose another card or payment method.')
          return actions.restart()
        }
        setError('Payment capture failed. Please contact support.')
        setSubmitting(false)
      },
      onCancel: () => {
        reportPaymentEvent(paypalRef.current?.getAttribute('data-order-id'), 'cancel')
        setError('PayPal payment was cancelled.')
        setSubmitting(false)
      },
      onError: (err: unknown) => {
        console.error('PayPal error:', err)
        const message = err instanceof Error ? err.message : String(err)
        reportPaymentEvent(paypalRef.current?.getAttribute('data-order-id'), 'error', message)
        setError(`PayPal error: ${message}`)
        setSubmitting(false)
      },
    }).render(paypalRef.current!)
  }, [paypalReady, router])

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 16px',
    border: '2px solid #FFD6E8',
    borderRadius: 12,
    fontSize: 14,
    outline: 'none',
    boxSizing: 'border-box',
    fontFamily: 'inherit',
  }

  const labelStyle: React.CSSProperties = {
    display: 'block',
    fontSize: 12,
    fontWeight: 600,
    color: '#9C7A8E',
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
  }

  if (items.length === 0) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
        <Navbar />
        <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 48, marginBottom: 16 }}>🛒</div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: '#4A3040', marginBottom: 8 }}>Your cart is empty</h2>
            <p style={{ color: '#9C7A8E', marginBottom: 24 }}>Add some flowers before checking out</p>
            <button onClick={() => router.push('/shop')} style={{
              background: '#EC4899', color: '#fff', padding: '12px 28px', borderRadius: 50,
              fontSize: 14, fontWeight: 700, border: 'none', cursor: 'pointer',
            }}>Shop Flowers</button>
          </div>
        </div>
        <Footer />
      </div>
    )
  }

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Navbar />

      <div style={{ maxWidth: 1000, margin: '0 auto', padding: '40px 20px', flex: 1, width: '100%' }}>
        <h1 style={{
          fontFamily: 'var(--font-playfair), serif',
          fontSize: 32,
          fontWeight: 700,
          color: '#4A3040',
          marginBottom: 32,
        }}>
          Checkout
        </h1>

        <div className="grid-checkout">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
            {/* Sender Info */}
            <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #FFE4EF', padding: 24 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: '#4A3040', marginBottom: 20 }}>Sender Information</h2>
              <div className="grid-form-2col">
                <div>
                  <label style={labelStyle}>Your Name *</label>
                  <input type="text" value={senderName} onChange={e => setSenderName(e.target.value)} style={inputStyle} placeholder="John Smith" />
                </div>
                <div>
                  <label style={labelStyle}>Email *</label>
                  <input type="email" value={senderEmail} onChange={e => setSenderEmail(e.target.value)} style={inputStyle} placeholder="john@example.com" />
                </div>
                <div>
                  <label style={labelStyle}>Phone</label>
                  <input type="tel" value={senderPhone} onChange={e => setSenderPhone(e.target.value)} style={inputStyle} placeholder="+1 555-0123" />
                </div>
                <div>
                  <label style={labelStyle}>Country</label>
                  <input type="text" value={senderCountry} onChange={e => setSenderCountry(e.target.value)} style={inputStyle} placeholder="United States" />
                </div>
              </div>
            </div>

            {/* Recipient Info */}
            <div style={{ background: '#fff', borderRadius: 16, border: '1px solid #FFE4EF', padding: 24 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700, color: '#4A3040', marginBottom: 20 }}>Recipient Information</h2>
              <div className="grid-form-2col">
                <div>
                  <label style={labelStyle}>Recipient Name *</label>
                  <input type="text" value={recipientName} onChange={e => setRecipientName(e.target.value)} style={inputStyle} placeholder="Sophea Chan" />
                </div>
                <div>
                  <label style={labelStyle}>Recipient Phone *</label>
                  <input type="tel" value={recipientPhone} onChange={e => setRecipientPhone(e.target.value)} style={inputStyle} placeholder="+855 12 345 678" />
                </div>
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={labelStyle}>Delivery Address *</label>
                  <input type="text" value={recipientAddress} onChange={e => setRecipientAddress(e.target.value)} style={inputStyle} placeholder="Street 123, Sangkat Boeung Keng Kang" />
                </div>
                <div>
                  <label style={labelStyle}>City *</label>
                  <select value={recipientCity} onChange={e => setRecipientCity(e.target.value)} style={inputStyle}>
                    {CITIES.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label style={labelStyle}>Delivery Date</label>
                  <input type="date" value={deliveryDate} onChange={e => setDeliveryDate(e.target.value)} style={inputStyle} min={earliestDate || undefined} />
                </div>
                <div>
                  <label style={labelStyle}>Preferred Time</label>
                  <select value={deliveryTime.startsWith('specific') ? 'specific' : deliveryTime} onChange={e => setDeliveryTime(e.target.value)} style={inputStyle}>
                    <option value="">Any time</option>
                    <option value="morning">Morning (8AM - 12PM)</option>
                    <option value="afternoon">Afternoon (12PM - 5PM)</option>
                    <option value="evening">Evening (5PM - 8PM)</option>
                    <option value="specific">Specific time...</option>
                  </select>
                </div>
                {deliveryTime.startsWith('specific') && (
                  <div>
                    <label style={labelStyle}>Specify Time</label>
                    <input type="time" value={deliveryTime.includes(':') ? deliveryTime.replace('specific:', '') : ''} onChange={e => setDeliveryTime(`specific:${e.target.value}`)} style={inputStyle} />
                  </div>
                )}
                <div style={{ gridColumn: '1 / -1', marginTop: -4 }}>
                  <div style={{ fontSize: 12, color: '#9C7A8E', background: '#FFF8FC', border: '1px solid #FFE4EF', borderRadius: 10, padding: '10px 14px', lineHeight: 1.6 }}>
                    &#128337; Delivery dates and times are <strong>{SHOP_TIME_ZONE_LABEL}</strong> &mdash; the florist&apos;s local time in Cambodia, not your own.
                    {shopTodayDate && <> It&apos;s <strong>{formatShopDate(shopTodayDate)}, {shopClock}</strong> in Phnom Penh right now.</>}
                    {earliestDate && (
                      pastCutoff
                        ? <> Same-day orders close at {SAME_DAY_CUTOFF_LABEL} Cambodia time, so the earliest delivery is <strong>{formatShopDate(earliestDate)}</strong>.</>
                        : <> Order before {SAME_DAY_CUTOFF_LABEL} Cambodia time for same-day delivery.</>
                    )}
                  </div>
                </div>
                <div>
                  <label style={labelStyle}>How did you hear about us? <span style={{ fontWeight: 400, color: '#C9A0B4' }}>(optional)</span></label>
                  <select value={heardFrom} onChange={e => setHeardFrom(e.target.value)} style={inputStyle}>
                    <option value="">Prefer not to say</option>
                    {SOURCES.map(src => <option key={src.key} value={src.key}>{src.label}</option>)}
                  </select>
                </div>
                {heardFrom === 'other' && (
                  <div>
                    <label style={labelStyle}>Where did you find us?</label>
                    <input type="text" value={heardFromDetail} onChange={e => setHeardFromDetail(e.target.value)} style={inputStyle} maxLength={200} placeholder="A blog, a wedding fair, a friend's post..." />
                  </div>
                )}
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={labelStyle}>Card Message</label>
                  <textarea
                    value={cardMessage}
                    onChange={e => setCardMessage(e.target.value)}
                    style={{ ...inputStyle, minHeight: 80, resize: 'vertical' }}
                    placeholder="Write a personal message to include with the flowers..."
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Order Summary */}
          <div style={{
            background: '#fff',
            borderRadius: 16,
            border: '1px solid #FFE4EF',
            padding: 24,
            position: 'sticky',
            top: 80,
          }}>
            <h2 style={{ fontSize: 18, fontWeight: 700, color: '#4A3040', marginBottom: 20 }}>Order Summary</h2>

            {items.map(item => (
              <div key={item.id} style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={item.img} alt={item.title} style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 8 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: '#4A3040' }}>{item.title}</div>
                  <div style={{ fontSize: 12, color: '#9C7A8E' }}>Qty: {item.qty}</div>
                </div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#4A3040' }}>${(item.price * item.qty).toFixed(2)}</div>
              </div>
            ))}

            {/* Promo code */}
            <div style={{ borderTop: '1px solid #FFE4EF', marginTop: 16, paddingTop: 16 }}>
              {promo ? (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#F0FDF4', border: '1px solid #BBF7D0', borderRadius: 10, padding: '10px 12px' }}>
                  <div style={{ fontSize: 13 }}>
                    <span style={{ fontWeight: 700, color: '#065F46', fontFamily: 'monospace' }}>{promo.code}</span>
                    <span style={{ color: '#059669', marginLeft: 8 }}>{promo.label}</span>
                    {autoReward && (
                      <div style={{ fontSize: 11, color: '#059669', marginTop: 2 }}>
                        &#127873; Your thank-you discount, applied automatically
                      </div>
                    )}
                  </div>
                  <button onClick={removePromo} style={{ background: 'none', border: 'none', color: '#9C7A8E', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Remove</button>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={promoInput}
                    onChange={e => setPromoInput(e.target.value.toUpperCase())}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyPromo() } }}
                    placeholder="Promo code"
                    style={{ flex: 1, padding: '10px 12px', border: '2px solid #FFD6E8', borderRadius: 10, fontSize: 14, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit', textTransform: 'uppercase' }}
                  />
                  <button onClick={applyPromo} disabled={promoLoading} style={{ background: '#4A3040', color: '#fff', padding: '0 18px', borderRadius: 10, fontSize: 13, fontWeight: 700, border: 'none', cursor: promoLoading ? 'default' : 'pointer', opacity: promoLoading ? 0.6 : 1 }}>
                    {promoLoading ? '…' : 'Apply'}
                  </button>
                </div>
              )}
              {promoError && <div style={{ color: '#DC2626', fontSize: 12, fontWeight: 600, marginTop: 8 }}>{promoError}</div>}
            </div>

            {/* Totals */}
            <div style={{ borderTop: '1px solid #FFE4EF', marginTop: 16, paddingTop: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14, color: '#7A5A6A' }}>
                <span>Subtotal</span>
                <span>${total.toFixed(2)}</span>
              </div>
              {discount > 0 && (
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14, color: '#059669', fontWeight: 600 }}>
                  <span>Discount{promo ? ` (${promo.code})` : ''}</span>
                  <span>−${discount.toFixed(2)}</span>
                </div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8, fontSize: 14, color: '#7A5A6A' }}>
                <span>Delivery Fee</span>
                {effectiveDelivery === 0 ? (
                  <span style={{ color: '#10B981', fontWeight: 600 }}>FREE</span>
                ) : (
                  <span>${effectiveDelivery.toFixed(2)}</span>
                )}
              </div>
              {effectiveDelivery === 0 && (
                <div style={{ background: '#D1FAE5', color: '#065F46', fontSize: 11, fontWeight: 600, padding: '4px 10px', borderRadius: 6, marginBottom: 12, textAlign: 'center' }}>
                  🎉 Free delivery applied!
                </div>
              )}
              <div style={{ borderTop: '1px solid #FFE4EF', paddingTop: 12, display: 'flex', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 17, fontWeight: 700, color: '#4A3040' }}>Total</span>
                <span style={{ fontSize: 17, fontWeight: 700, color: '#DB2777' }}>${grandTotal.toFixed(2)}</span>
              </div>
            </div>

            {error && <div style={{ color: '#DC2626', fontSize: 13, fontWeight: 600, marginTop: 16 }}>{error}</div>}

            {/* PayPal Payment */}
            <div style={{ marginTop: 20 }}>
              {!paypalReady && (
                <div style={{ textAlign: 'center', padding: 16, color: '#C9A0B4', fontSize: 14 }}>
                  Loading payment...
                </div>
              )}
              <div ref={paypalRef} />
              {submitting && (
                <div style={{ textAlign: 'center', padding: 12, color: '#9C7A8E', fontSize: 14 }}>
                  Processing your payment...
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Script
        src={`https://www.paypal.com/sdk/js?client-id=${process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID}&currency=USD`}
        onReady={() => setPaypalReady(true)}
      />
      <Footer />
    </div>
  )
}
