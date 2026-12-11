export function createPaymentClient(key: string, mode: 'live' | 'test') {
  const baseURL = mode === 'test'
    ? 'https://sandbox.payments.example.com'
    : 'https://api.payments.example.com'

  return {
    async charge(amount: number) {
      // Stand-in for the provider's SDK, which would call `baseURL` with `key`.
      return {
        id: `${mode === 'test' ? 'test' : 'ch'}_${Date.now().toString(36)}`,
        amount,
        endpoint: baseURL,
        keyHint: key.slice(-4)
      }
    }
  }
}
