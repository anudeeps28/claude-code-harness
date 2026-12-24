// The only address the page talks to: the worker's, on this computer.
const ADDRESS = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
const HIGHEST_PORT = 65535;

export function checkAddress(address: string): string {
  const port = Number(ADDRESS.exec(address)?.[1]);
  if (!(port <= HIGHEST_PORT)) throw new Error(`not an address of the worker: ${address}`);
  return address;
}
