// Whether what the system said of a notification counts as it having arrived (not a test file).

export interface Answer {
  readonly shown: number;
  readonly failed: string | null;
}

export interface Where {
  readonly platform: string;
  readonly githubActions: string | undefined;
  readonly packaged: boolean;
}

// macOS's "notifications are not allowed". The full stop keeps error 10, 11 and so on out.
const NOT_ALLOWED = /\bUNErrorDomain error 1\./;

// A fresh Mac asks to allow them and on GitHub nobody can click there, so there, and only for the packaged app,
// that one refusal is accepted: no pop-up is seen, which a person looks at on their own Mac.
export function arrivalOf({ shown, failed }: Answer, where: Where): 'shown' | 'not-allowed' | 'wrong' {
  if (shown === 1 && failed === null) return 'shown';
  const unallowable = where.platform === 'darwin' && where.githubActions === 'true' && where.packaged;
  return unallowable && shown === 0 && failed !== null && NOT_ALLOWED.test(failed) ? 'not-allowed' : 'wrong';
}
