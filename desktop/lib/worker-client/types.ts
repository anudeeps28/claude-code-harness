export type Result<T = unknown> =
  | { readonly ok: true; readonly data: T }
  // status 0: no answer came.
  | { readonly ok: false; readonly status: number; readonly message: string };

export interface WorkerClient {
  readonly getJson: (path: string) => Promise<Result>;
  readonly post: (path: string) => Promise<Result>;
}
