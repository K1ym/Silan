import { PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { ImeSensitiveCheckResult } from "./types.ts";

const ZERO_WIDTH_AND_FORMAT_RX =
  /[\u00AD\u034F\u061C\u115F\u1160\u180B-\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu;

/** Explicit blocklist of password managers, authenticators, banking, payment, and crypto wallet packages. */
const BLOCKED_EXACT_PACKAGES = new Set<string>([
  "com.eg.android.alipaygphone",
  "com.unionpay",
  "com.icbc",
  "com.chinamworld.main",
  "com.chinamworld.bocmbci",
  "com.android.bankabc",
  "cmb.pb",
  "com.bankcomm.bankcomm",
  "com.pingan.paces.ccms",
  "com.jd.jrapp",
  "com.paypal.android.p2pmobile",
  "com.venmo",
  "com.squareup.cash",
  "com.chase.sig.android",
  "com.wf.wellsfargomobile",
  "com.infonow.bofa",
  "com.citi.citimobile",
  "com.revolut.revolut",
  "com.transferwise.android",
  "com.coinbase.android",
  "io.metamask",
  "com.wallet.crypto.trustapp",
  "com.binance.dev",
  "com.google.android.apps.walletnfcrel",
  "com.samsung.android.spay",
  "com.agilebits.onepassword",
  "com.onepassword.android",
  "com.x8bit.bitwarden",
  "keepass2android.keepass2android",
  "com.kunzisoft.keepass.free",
  "com.lastpass.lpandroid",
  "com.dashlane",
  "com.authy.authy",
  "com.google.android.apps.authenticator2",
  "com.azure.authenticator",
  "com.duosecurity.duomobile",
  "proton.android.pass",
]);

const BLOCKED_PACKAGE_SEGMENT_RX =
  /(?:^|[._-])(?:bank|banking|mbank|ebank|alipay|unionpay|icbc|ccb|bocmbci|bankabc|bankcomm|wallet|paypal|venmo|cashapp|spay|gpay|authenticator|1password|onepassword|bitwarden|keepass|lastpass|dashlane|enpass|nordpass|keychain|metamask|coinbase|binance|trustapp|passwordmanager|passkey)(?:$|[._-])/i;

const OTP_KEYWORD_WITH_CODE_RX =
  /(?:验证码|动态码|动态密码|校验码|一次性密码|短信验证码|短信码|安全码|登录码|确认码|verification\s*code|one[- ]time\s*(?:pass)?code|passcode|otp|2fa(?:\s*code)?|mfa(?:\s*code)?|auth(?:entication)?\s*code|security\s*code)\s*(?:(?:[:：=为是]|\bis\b)\s*)?(?:\d{4,8}|[A-Za-z0-9]{4,10})(?![A-Za-z0-9])/i;

const GENERIC_EN_OTP_CODE_RX =
  /\b(?:(?:your|the|login|sign[- ]?in|confirm(?:ation)?|verify|pin|access)\s+)?code\s*(?:is\s*|[:：=]\s*)?\d{4,8}(?!\d)/i;

const CODE_BEFORE_OTP_KEYWORD_RX =
  /(?<!\d)\d{4,8}\s*(?:(?:是|为|\bis\b)\s*)?(?:您的|你的|your\s+)?(?:验证码|动态码|校验码|安全码|短信码|verification\s*code|passcode|otp|2fa|security\s*code|login\s*code)/i;

const PURE_PIN_OR_OTP_RX = /^\s*\d{4,8}\s*$/;

const PASSWORD_OR_SEED_RX =
  /(?:(?:支付|交易|取款|登录|银行卡|开机|解锁)?密码|口令|助记词|私钥|恢复短语|password|passwd|passphrase|pin\s*code|cvv|cvc|security\s*code|secret\s*key|private\s*key|seed\s*phrase|recovery\s*phrase|mnemonic)\s*(?:(?:[:：=为是]|\bis\b)\s*)?\S{3,}/i;

const BANK_CARD_CANDIDATE_RX = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;

const DEFAULT_SCANNER = new PreSendSecretScanner();

function normalizeSensitiveText(raw: string): string {
  return raw.normalize("NFKC").replace(ZERO_WIDTH_AND_FORMAT_RX, "").trim();
}

function passesLuhnCheck(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

export function isBlockedSensitiveAppPackage(appPackage: string): boolean {
  const normalized = normalizeSensitiveText(appPackage).toLowerCase();
  if (!normalized) return true;
  if (BLOCKED_EXACT_PACKAGES.has(normalized)) return true;
  return BLOCKED_PACKAGE_SEGMENT_RX.test(normalized);
}

/**
 * Defense-in-depth server-side blocker for Tier-B IME typing capture.
 * Rejects sensitive fields, banking/payment/password-manager app packages,
 * OTP/PIN codes, passwords/seed phrases, Luhn-valid payment cards, and secret/key material
 * BEFORE any data can ever touch SQLite.
 */
export function inspectImePayloadSensitivity(params: {
  isSensitiveField: boolean;
  appPackage: string;
  text: string;
  scanner?: PreSendSecretScanner;
}): ImeSensitiveCheckResult {
  if (params.isSensitiveField !== false) {
    return {
      blocked: true,
      reasonCode: "sensitive_field_flag",
      detail: "Sensitive input fields are strictly excluded from IME capture",
    };
  }

  if (isBlockedSensitiveAppPackage(params.appPackage)) {
    return {
      blocked: true,
      reasonCode: "blocked_app_package",
      detail: "Banking, payment, wallet, and password-manager apps are blocked from IME capture",
    };
  }

  const normalized = normalizeSensitiveText(params.text);
  const scanner = params.scanner ?? DEFAULT_SCANNER;
  const scanRaw = scanner.scan(params.text);
  const scanNorm = normalized !== params.text ? scanner.scan(normalized) : scanRaw;
  if (!scanRaw.clean || !scanNorm.clean) {
    return {
      blocked: true,
      reasonCode: "secret_pattern",
      detail: "Detected credential, API key, private key, or vault secret pattern",
    };
  }

  if (
    PURE_PIN_OR_OTP_RX.test(normalized) ||
    OTP_KEYWORD_WITH_CODE_RX.test(normalized) ||
    GENERIC_EN_OTP_CODE_RX.test(normalized) ||
    CODE_BEFORE_OTP_KEYWORD_RX.test(normalized)
  ) {
    return {
      blocked: true,
      reasonCode: "otp_or_pin",
      detail: "Detected OTP, verification code, or numeric PIN",
    };
  }

  if (PASSWORD_OR_SEED_RX.test(normalized)) {
    return {
      blocked: true,
      reasonCode: "password_or_seed",
      detail: "Detected password, passphrase, CVV, private key, or recovery phrase",
    };
  }

  BANK_CARD_CANDIDATE_RX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BANK_CARD_CANDIDATE_RX.exec(normalized)) !== null) {
    const digits = match[0].replace(/[ -]/g, "");
    if (passesLuhnCheck(digits)) {
      return {
        blocked: true,
        reasonCode: "payment_card",
        detail: "Detected Luhn-valid payment card number",
      };
    }
  }

  return { blocked: false };
}
