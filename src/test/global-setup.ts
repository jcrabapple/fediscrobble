import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';

export default function setup() {
	for (const suffix of ['', '-wal', '-shm']) {
		rmSync(`./data/test.db${suffix}`, { force: true });
	}
	execSync('pnpm drizzle-kit push --force', {
		stdio: 'pipe',
		env: {
			...process.env,
			DATABASE_URL: './data/test.db'
		}
	});
}
