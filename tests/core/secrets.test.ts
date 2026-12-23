import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/core/errors.js';
import { readSecret } from '../../src/core/secrets.js';
import { createSecretFiles } from './secretFiles.js';

const files = createSecretFiles();
afterAll(files.cleanup);

describe('readSecret', () => {
	it('retire le retour à la ligne final d’un secret', () => {
		expect(readSecret({ T_FILE: files.fileWith('abc\n') }, 'T')).toBe('abc');
		expect(readSecret({ T_FILE: files.fileWith('abc\r\n') }, 'T')).toBe('abc');
	});

	it('renvoie undefined sans variable _FILE, ou si elle est vide', () => {
		expect(readSecret({}, 'T')).toBeUndefined();
		expect(readSecret({ T_FILE: '  ' }, 'T')).toBeUndefined();
	});

	it('ignore un secret donné directement', () => {
		expect(readSecret({ T: 'abc' }, 'T')).toBeUndefined();
	});

	it('signale un fichier absent en nommant la variable, sans son chemin', () => {
		const path = files.missing();
		const read = (): unknown => readSecret({ T_FILE: path }, 'T');

		expect(read).toThrow(ConfigError);
		expect(read).toThrow('T_FILE');
		// Un secret collé par erreur à la place du chemin ne doit pas sortir.
		expect(read).not.toThrow(path);
	});

	it('refuse un fichier vide', () => {
		const read = (): unknown => readSecret({ T_FILE: files.fileWith(' \n') }, 'T');

		expect(read).toThrow(ConfigError);
		expect(read).toThrow('T_FILE');
	});
});
