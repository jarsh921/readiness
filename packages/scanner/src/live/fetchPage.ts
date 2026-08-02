export interface FetchedPage {
  status: number;
  headers: Headers;
  body: string;
}

export function makeFetchPage(baseUrl: string) {
  return async function fetchPage(path: string, init?: RequestInit): Promise<FetchedPage> {
    const url = new URL(path, baseUrl).toString();
    const response = await fetch(url, {
      redirect: "follow",
      ...init,
    });
    const body = await response.text();
    return { status: response.status, headers: response.headers, body };
  };
}
