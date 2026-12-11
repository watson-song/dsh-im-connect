declare module 'qrcode-terminal' {
  interface Options {
    small?: boolean;
  }

  function generate(input: string, opts?: Options, cb?: (qr: string) => void): void;
  function setErrorLevel(level: 'L' | 'M' | 'Q' | 'H'): void;

  const qrcode: {
    generate: typeof generate;
    setErrorLevel: typeof setErrorLevel;
  };

  export default qrcode;
}
