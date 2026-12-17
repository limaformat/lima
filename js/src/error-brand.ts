import { version } from './version.ts'

export function brandError(error: Error, brand: symbol): void {
	Object.defineProperty(error, brand, { value: version, writable: true, enumerable: false, configurable: true })
}

export function hasErrorBrand(value: unknown, brand: symbol): boolean {
	try {
		return value != null && Object.getOwnPropertyDescriptor(value, brand)?.value === version
	} catch {
		// A proxy or a cross-origin window can refuse the descriptor read.
		return false
	}
}
