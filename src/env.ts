/**
 * Ambiente do Worker: bindings do wrangler.jsonc (tipados em worker-configuration.d.ts)
 * mais os segredos opcionais, que o `wrangler types` não enxerga porque não ficam no arquivo.
 */
export type AppEnv = Env & {
  // Acesso (ver src/auth.ts). Pelo menos um dos dois precisa estar configurado.
  ACCESS_TEAM_DOMAIN?: string; // ex.: "minhaequipe.cloudflareaccess.com"
  ACCESS_AUD?: string; // "Application Audience (AUD) Tag" da aplicação no Zero Trust
  PJRADAR_API_TOKEN?: string; // segredo: token Bearer para uso por script ou sem Access
  PERMITIR_SEM_AUTH?: string; // "true" só em desenvolvimento local (.dev.vars)

  // Provedores de LLM (todos opcionais; o Workers AI funciona sem chave)
  GEMINI_API_KEY?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_MODEL?: string;
  DASHSCOPE_API_KEY?: string;
  DASHSCOPE_BASE_URL?: string;
  QWEN_MODEL?: string;
  LLM_ORDEM?: string; // ex.: "gemini,deepseek,qwen,workers-ai"
  AI_GATEWAY_ID?: string; // roteia Gemini e DeepSeek pelo AI Gateway quando definido
  CF_ACCOUNT_ID?: string;
  CF_AIG_TOKEN?: string; // segredo: token do AI Gateway autenticado (opcional)

  PERFIL_PROPONENTE?: string; // sobrescreve src/perfil.ts sem commit

  // Boletim por e-mail (binding send_email opcional)
  EMAIL?: SendEmail;
  NEWSLETTER_REMETENTE?: string;

  // Limites de pedidos (binding ratelimits opcional)
  LIMITE_LLM?: RateLimit;
};
