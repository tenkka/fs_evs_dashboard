export type MailMessage = {
  to: string[];
  subject: string;
  text: string;
  attachment?: { name: string; bytes: Buffer };
};

export interface MailProvider {
  send(message: MailMessage): Promise<void>;
}

/**
 * No provider is connected yet. Once ISSI confirms Gmail API or Microsoft Graph,
 * return that implementation here using credentials from server environment variables.
 */
export function mailProvider(): MailProvider | null {
  return null;
}

/** Optional comma-separated list of domains that may receive contract email. */
export function allowedDomains() {
  return (process.env.CONTRACT_MAIL_ALLOWED_DOMAINS ?? "").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);
}

export function blockedRecipients(to: string[], domains = allowedDomains()) {
  if (!domains.length) return [];
  return to.filter((address) => !domains.includes(address.split("@").pop()!.toLowerCase()));
}
