/** Fixed short failure codes for launched runs; details stay in host diagnostics. */
export class LaunchFailure extends Error {
  constructor(code, detail = '') {
    super(code)
    this.name = 'LaunchFailure'
    this.code = code
    this.detail = detail
  }
}