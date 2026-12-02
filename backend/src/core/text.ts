export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

/** "priya@gmail.com" → "p***@gmail.com": enough to follow a request through the logs without printing the address. */
export const maskEmail = (email: string) => {
  const [name, domain] = email.split('@');
  return domain ? `${name.slice(0, 1)}***@${domain}` : '***';
};

/** "+91 98765 43210" → "***3210": enough to tell two numbers apart in a log, not to call one. */
export const maskPhone = (phone: string) => `***${phone.replace(/\D/g, '').slice(-4)}`;

/** A recipient for logs: an e-mail address or a phone number, masked either way. */
export const maskRecipient = (to: string) => (to.includes('@') ? maskEmail(to) : maskPhone(to));
