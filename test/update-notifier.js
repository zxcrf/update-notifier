import process from 'node:process';
import fs from 'node:fs';
import test from 'ava';
import esmock from 'esmock';

const generateSettings = (options = {}) => ({
	pkg: {
		name: 'update-notifier-tester',
		version: '0.0.2',
	},
	distTag: options.distTag,
});

const createUpdateNotifierClass = async ({childMocks = {}, isInCi = false} = {}) => esmock('../update-notifier.js', {
	...childMocks,
	'is-in-ci': isInCi,
});

let argv;
let configstorePath;

test.beforeEach(() => {
	// Prevents NODE_ENV 'test' default behavior which disables `update-notifier`
	process.env.NODE_ENV = 'ava-test';

	argv = [...process.argv];
});

test.afterEach(() => {
	delete process.env.NO_UPDATE_NOTIFIER;
	process.argv = argv;

	setTimeout(() => {
		try {
			fs.unlinkSync(configstorePath);
		} catch {}
	}, 10_000);
});

test('fetch info', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	const update = await updateNotifier(generateSettings()).fetchInfo();
	console.log(update);
	t.is(update.latest, '0.0.2');
});

test('fetch info with dist-tag', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	const update = await updateNotifier(generateSettings({distTag: '0.0.3-rc1'})).fetchInfo();
	t.is(update.latest, '0.0.3-rc1');
});

for (const {title, current, latest, distTag, expectedType} of [
	{
		title: 'latest when versions match',
		current: '1.0.0',
		latest: '1.0.0',
		expectedType: 'latest',
	},
	{
		title: 'patch update type',
		current: '1.0.0',
		latest: '1.0.1',
		expectedType: 'patch',
	},
	{
		title: 'minor update type',
		current: '1.0.0',
		latest: '1.1.0',
		expectedType: 'minor',
	},
	{
		title: 'major update type',
		current: '1.0.0',
		latest: '2.0.0',
		expectedType: 'major',
	},
	{
		title: 'prerelease update type',
		current: '1.0.0-beta.0',
		latest: '1.0.0-beta.1',
		expectedType: 'prerelease',
	},
	{
		title: 'custom dist-tag is used when semver diff is null',
		current: '1.0.0',
		latest: '1.0.0',
		distTag: 'beta',
		expectedType: 'beta',
	},
]) {
	test(`fetch info resolves ${title}`, async t => {
		const {default: UpdateNotifier} = await createUpdateNotifierClass({
			childMocks: {
				'latest-version': async () => latest,
			},
		});

		const notifier = new UpdateNotifier({
			pkg: {
				name: 'update-notifier-tester',
				version: current,
			},
			distTag,
		});
		configstorePath = notifier.config.path;

		const update = await notifier.fetchInfo();

		t.deepEqual(update, {
			latest,
			current,
			type: expectedType,
			name: 'update-notifier-tester',
		});
	});
}

test('don\'t initialize configStore when NO_UPDATE_NOTIFIER is set', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	process.env.NO_UPDATE_NOTIFIER = '1';
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('don\'t initialize configStore when --no-update-notifier is set', async t => {
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	configstorePath = updateNotifier(generateSettings()).config.path;
	process.argv.push('--no-update-notifier');
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('don\'t initialize configStore when NODE_ENV === "test"', async t => {
	process.env.NODE_ENV = 'test';
	const updateNotifier = await esmock('../index.js', undefined, {'is-in-ci': false});
	const notifier = updateNotifier(generateSettings());
	t.is(notifier.config, undefined);
});

test('check() loads cached update info using current package version and clears cache', async t => {
	const {default: UpdateNotifier} = await esmock('../update-notifier.js', {
		'is-in-ci': false,
	});

	const notifier = new UpdateNotifier(generateSettings());
	configstorePath = notifier.config.path;
	notifier.config.clear();

	notifier.config.set('update', {
		latest: '1.0.0',
		current: '0.0.1',
		type: 'major',
		name: 'update-notifier-tester',
	});

	notifier.check();

	t.deepEqual(notifier.update, {
		latest: '1.0.0',
		current: '0.0.2',
		type: 'major',
		name: 'update-notifier-tester',
	});

	t.is(notifier.config.get('update'), undefined);
});

test('check() spawns a background update check only after the configured interval elapses', async t => {
	const spawns = [];
	const fakeChild = {
		unrefCalled: false,
		unref() {
			this.unrefCalled = true;
		},
	};

	const {default: UpdateNotifier} = await esmock('../update-notifier.js', {
		'node:child_process': {
			spawn(...arguments_) {
				spawns.push(arguments_);
				return fakeChild;
			},
		},
		'is-in-ci': false,
	});

	const notifier = new UpdateNotifier({
		...generateSettings(),
		updateCheckInterval: 60_000,
	});
	configstorePath = notifier.config.path;
	notifier.config.clear();
	notifier.config.set('lastUpdateCheck', Date.now());

	notifier.check();
	t.is(spawns.length, 0);

	notifier.config.set('lastUpdateCheck', Date.now() - 60_001);
	notifier.check();

	t.is(spawns.length, 1);
	t.true(fakeChild.unrefCalled);
	t.is(spawns[0][0], process.execPath);
	t.true(spawns[0][1][0].endsWith('check.js'));
	t.deepEqual(JSON.parse(spawns[0][1][1]), {
		pkg: {
			name: 'update-notifier-tester',
			version: '0.0.2',
		},
		distTag: 'latest',
		updateCheckInterval: 60_000,
	});
	t.like(spawns[0][2], {
		detached: true,
		stdio: 'ignore',
	});
});

test('check() loads cached update info and still schedules a refresh when the interval has elapsed', async t => {
	const spawns = [];
	const fakeChild = {
		unref() {},
	};

	const {default: UpdateNotifier} = await esmock('../update-notifier.js', {
		'node:child_process': {
			spawn(...arguments_) {
				spawns.push(arguments_);
				return fakeChild;
			},
		},
		'is-in-ci': false,
	});

	const notifier = new UpdateNotifier({
		...generateSettings(),
		updateCheckInterval: 60_000,
	});
	configstorePath = notifier.config.path;
	notifier.config.clear();

	notifier.config.set({
		update: {
			latest: '1.0.0',
			current: '0.0.1',
			type: 'major',
			name: 'update-notifier-tester',
		},
		lastUpdateCheck: Date.now() - 60_001,
	});

	notifier.check();

	t.deepEqual(notifier.update, {
		latest: '1.0.0',
		current: '0.0.2',
		type: 'major',
		name: 'update-notifier-tester',
	});
	t.is(notifier.config.get('update'), undefined);
	t.is(spawns.length, 1);
});

test('check() does not spawn when the user has opted out', async t => {
	const spawns = [];
	const fakeChild = {
		unref() {},
	};

	const {default: UpdateNotifier} = await esmock('../update-notifier.js', {
		'node:child_process': {
			spawn(...arguments_) {
				spawns.push(arguments_);
				return fakeChild;
			},
		},
		'is-in-ci': false,
	});

	const notifier = new UpdateNotifier({
		...generateSettings(),
		updateCheckInterval: 60_000,
	});
	configstorePath = notifier.config.path;
	notifier.config.clear();

	notifier.config.set({
		optOut: true,
		lastUpdateCheck: Date.now() - 60_001,
	});

	notifier.check();

	t.is(notifier.update, undefined);
	t.is(spawns.length, 0);
});

test('supports deprecated packageName/packageVersion options', async t => {
	const {default: UpdateNotifier} = await esmock('../update-notifier.js', {
		'is-in-ci': false,
	});

	const notifier = new UpdateNotifier({
		packageName: 'deprecated-update-notifier-tester',
		packageVersion: '1.2.3',
	});
	configstorePath = notifier.config.path;

	t.is(notifier._packageName, 'deprecated-update-notifier-tester');
	t.truthy(notifier.config);
});

for (const {title, options, message} of [
	{
		title: 'pkg is missing entirely',
		options: {},
		message: 'pkg.name and pkg.version required',
	},
	{
		title: 'pkg.name is missing',
		options: {pkg: {version: '1.2.3'}},
		message: 'pkg.name and pkg.version required',
	},
	{
		title: 'pkg.version is missing',
		options: {pkg: {name: 'broken-package'}},
		message: 'pkg.name and pkg.version required',
	},
	{
		title: 'deprecated packageName fallback is missing a version',
		options: {packageName: 'broken-package'},
		message: 'pkg.name and pkg.version required',
	},
]) {
	test(`constructor throws when ${title}`, async t => {
		const {default: UpdateNotifier} = await createUpdateNotifierClass();
		t.throws(() => new UpdateNotifier(options), {message});
	});
}

for (const {title, mutate, isInCi = false} of [
	{
		title: 'NO_UPDATE_NOTIFIER is set',
		mutate() {
			process.env.NO_UPDATE_NOTIFIER = '1';
		},
	},
	{
		title: '--no-update-notifier flag is present',
		mutate() {
			process.argv.push('--no-update-notifier');
		},
	},
	{
		title: 'NODE_ENV is test',
		mutate() {
			process.env.NODE_ENV = 'test';
		},
	},
	{
		title: 'the process is running in CI',
		mutate() {},
		isInCi: true,
	},
]) {
	test(`constructor skips config initialization when ${title}`, async t => {
		mutate();
		const {default: UpdateNotifier} = await createUpdateNotifierClass({isInCi});
		const notifier = new UpdateNotifier(generateSettings());
		t.is(notifier.config, undefined);
	});
}

for (const scenario of [
	{
		title: 'no cached update exists and interval has not elapsed',
		configValues: {lastUpdateCheck: Date.now()},
		expectedSpawnCount: 0,
		expectedUpdate: undefined,
	},
	{
		title: 'cached update exists and interval has not elapsed',
		configValues: {
			update: {
				latest: '1.0.0',
				current: '0.0.1',
				type: 'major',
				name: 'update-notifier-tester',
			},
			lastUpdateCheck: Date.now(),
		},
		expectedSpawnCount: 0,
		expectedUpdate: {
			latest: '1.0.0',
			current: '0.0.2',
			type: 'major',
			name: 'update-notifier-tester',
		},
	},
	{
		title: 'no cached update exists and interval has elapsed',
		configValues: {lastUpdateCheck: Date.now() - 60_001},
		expectedSpawnCount: 1,
		expectedUpdate: undefined,
	},
	{
		title: 'lastUpdateCheck is in the future',
		configValues: {lastUpdateCheck: Date.now() + 60_000},
		expectedSpawnCount: 0,
		expectedUpdate: undefined,
	},
	{
		title: 'the interval is zero',
		configValues: {lastUpdateCheck: Date.now()},
		updateCheckInterval: 0,
		expectedSpawnCount: 1,
		expectedUpdate: undefined,
	},
]) {
	test(`check() handles case where ${scenario.title}`, async t => {
		const {
			configValues,
			updateCheckInterval = 60_000,
			expectedSpawnCount,
			expectedUpdate,
		} = scenario;

		const spawns = [];
		const {default: UpdateNotifier} = await createUpdateNotifierClass({
			childMocks: {
				'node:child_process': {
					spawn(...arguments_) {
						spawns.push(arguments_);
						return {unref() {}};
					},
				},
			},
		});

		const notifier = new UpdateNotifier({
			...generateSettings(),
			updateCheckInterval,
		});
		configstorePath = notifier.config.path;
		notifier.config.clear();

		notifier.config.set(configValues);
		notifier.check();

		t.is(spawns.length, expectedSpawnCount);
		t.deepEqual(notifier.update, expectedUpdate);
		t.is(notifier.config.get('update'), undefined);
	});
}
