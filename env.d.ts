declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    FILES: R2Bucket;
    OPENAI_API_KEY?: string;
    ADMIN_EMAILS?: string;
    NEXT_PUBLIC_SITE_URL?: string;
    PAYMENT_GATEWAY_URL?: string;
    PAYMENT_MERCHANT_ID?: string;
    PAYMENT_WEBHOOK_SECRET?: string;
    CAD_CONVERTER_URL?: string;
    CAD_CONVERTER_TOKEN?: string;
    PUBLIC_AUTH_MODE?: string;
    PUBLIC_LOGIN_URL?: string;
    AUTH_PROXY_SECRET?: string;
    DAILY_GENERATION_COST_LIMIT?: string;
    USER_DAILY_GENERATION_LIMIT?: string;
    ANALYSIS_PLATFORM_DAILY_LIMIT?: string;
    ANALYSIS_USER_DAILY_LIMIT?: string;
    ANALYSIS_PROJECT_DAILY_LIMIT?: string;
  }
}
