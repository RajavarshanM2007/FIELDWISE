import { OpenAQ, OpenAQError } from '../../backend/src/openaq';

export const POWERSHELL_HELP = `
OPENAQ_API_KEY is not set. One-time setup (run these in YOUR terminal — do not paste the key into any chat):

  1. Get a free key: sign in at https://explore.openaq.org → account/settings → API key.
  2. Store it for your Windows user (input is hidden):

     $s = Read-Host "OpenAQ API key" -AsSecureString
     [Environment]::SetEnvironmentVariable("OPENAQ_API_KEY", [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)), "User")

  3. Close and reopen the terminal / VS Code (so it sees the new variable), then run the command again.

  Only for the current PowerShell session instead:   $env:OPENAQ_API_KEY = "<your key>"
`;

/** Returns an authenticated client, or exits with a clear message (2 = no key, 3 = key rejected, 1 = unreachable). Never prints the key. */
export async function requireApi(minGapMs = 1100): Promise<OpenAQ> {
  const key = process.env.OPENAQ_API_KEY?.trim();
  if (!key) { console.error(POWERSHELL_HELP); process.exit(2); }
  const api = new OpenAQ(key, undefined, minGapMs);
  try {
    const a = await api.verifyAuth();
    console.log(`✓ Authenticated with OpenAQ${a.rateLimit.limit ? ` (API reports a limit of ${a.rateLimit.limit}/min)` : ''}`);
  } catch (e) {
    if (e instanceof OpenAQError && (e.kind === 'auth' || e.kind === 'forbidden')) { console.error(`✗ OpenAQ rejected the API key (HTTP ${e.status}). (The key was not printed.)`); process.exit(3); }
    console.error(`✗ Could not reach OpenAQ: ${(e as Error).message}`); process.exit(1);
  }
  return api;
}
