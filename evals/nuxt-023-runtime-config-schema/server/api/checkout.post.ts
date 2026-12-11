import { z } from 'zod'

const bodySchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    quantity: z.number().int().positive()
  })).min(1)
})

const prices: Record<string, number> = { tee: 25, mug: 12, cap: 18 }

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)

  if (!config.paymentKey) {
    throw createError({ statusCode: 500, statusMessage: 'Payment key is not configured' })
  }

  const { items } = await readValidatedBody(event, bodySchema.parse)

  const maxItems = Number(config.public.maxCartItems)
  const count = items.reduce((n, item) => n + item.quantity, 0)
  if (count > maxItems) {
    throw createError({ statusCode: 400, statusMessage: `A cart holds at most ${maxItems} items` })
  }

  const mode = String(config.public.checkoutMode).trim().toLowerCase()
  const payments = createPaymentClient(config.paymentKey, mode === 'test' ? 'test' : 'live')

  const total = items.reduce((sum, item) => sum + (prices[item.id] ?? 0) * item.quantity, 0)
  const charge = await payments.charge(total)

  return { orderId: charge.id, total }
})
