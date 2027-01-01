/** Invalid caller-provided input */
export class InputError extends Error {
	/**
	 * @param {string} message
	 * @param {ErrorOptions} [opts]
	 */
	constructor(message, opts) {
		super(message, opts)
		this.name = 'InputError'
	}
}
