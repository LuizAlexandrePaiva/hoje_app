// Função do Netlify: /api/cambio, a cotação do dólar em reais.
import { handleCambio } from '../lib/cambio-core.mjs';

// Opcional: chave gratuita da AwesomeAPI, guardada nas variáveis do site no Netlify.
const awesomeKey = () => String(globalThis.Netlify?.env?.get?.('AWESOMEAPI_KEY') || process.env.AWESOMEAPI_KEY || '').trim();

export default async (req) => handleCambio(req, { awesomeKey: awesomeKey() });

export const config = { path: '/api/cambio' };
