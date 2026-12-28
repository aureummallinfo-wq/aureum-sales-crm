'use strict';

// Pure inspection helper for disposable testing. It does not create, stop,
// rename, start, promote or probe containers and does not prove isolation.
const { isDeepStrictEqual } = require('node:util');

function assertSame(a, b, field) {
  if (!isDeepStrictEqual(a, b)) throw new Error(`CANDIDATE_PARITY_${field.toUpperCase()}`);
}
function envMap(env) {
  if (!Array.isArray(env)) throw new Error('CANDIDATE_PARITY_ENV');
  const result = new Map();
  for (const line of env) {
    if (typeof line !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(line)) throw new Error('CANDIDATE_PARITY_ENV');
    const index = line.indexOf('='); const key = line.slice(0, index);
    if (result.has(key)) throw new Error('CANDIDATE_PARITY_ENV_DUPLICATE');
    result.set(key, line.slice(index + 1));
  }
  return result;
}
function normalizedMounts(mounts) {
  if (!Array.isArray(mounts)) throw new Error('CANDIDATE_PARITY_MOUNTS');
  return mounts.map(({ Type, Source, Destination, Mode, RW, Propagation, Name, Driver }) =>
    ({ Type, Source, Destination, Mode, RW, Propagation, Name, Driver }))
    .sort((a, b) => String(a.Destination).localeCompare(String(b.Destination)));
}
function verifyCandidate(oldContainer, candidate, options) {
  if (!oldContainer?.Config || !candidate?.Config || !oldContainer.HostConfig || !candidate.HostConfig ||
      !/^sha256:[a-f0-9]{64}$/.test(options?.expectedImageId || '') || candidate.Image !== options.expectedImageId ||
      !['private', 'final'].includes(options?.stage)) throw new Error('CANDIDATE_PARITY_INPUT');
  const originalEnv = envMap(oldContainer.Config.Env);
  const candidateEnv = envMap(candidate.Config.Env);
  if (options.stage === 'private') {
    if (!/^container:[a-f0-9]{64}$/.test(options.network || '') || candidate.HostConfig.NetworkMode !== options.network ||
        !Number.isInteger(options.port) || options.port < 1024 || options.port > 65535 ||
        !originalEnv.has('PORT') || candidateEnv.get('PORT') !== String(options.port) ||
        candidateEnv.get('PORT') === originalEnv.get('PORT')) throw new Error('CANDIDATE_PARITY_PRIVATE_NETWORK');
    originalEnv.delete('PORT'); candidateEnv.delete('PORT');
    assertSame(candidate.HostConfig.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 }, 'RESTART');
  } else {
    assertSame(candidate.HostConfig.NetworkMode, oldContainer.HostConfig.NetworkMode, 'NETWORK');
    assertSame(candidate.HostConfig.RestartPolicy, oldContainer.HostConfig.RestartPolicy, 'RESTART');
  }
  assertSame([...candidateEnv.entries()].sort(), [...originalEnv.entries()].sort(), 'ENV');
  assertSame(normalizedMounts(candidate.Mounts), normalizedMounts(oldContainer.Mounts), 'MOUNTS');
  for (const key of ['User', 'WorkingDir', 'Entrypoint', 'Cmd', 'ExposedPorts', 'Volumes', 'StopSignal',
    'StopTimeout', 'Healthcheck', 'Shell', 'OpenStdin', 'StdinOnce', 'Tty', 'AttachStdin', 'AttachStdout', 'AttachStderr']) {
    assertSame(candidate.Config[key], oldContainer.Config[key], `CONFIG_${key}`);
  }
  const oldHost = { ...oldContainer.HostConfig }, newHost = { ...candidate.HostConfig };
  delete oldHost.NetworkMode; delete newHost.NetworkMode; delete oldHost.RestartPolicy; delete newHost.RestartPolicy;
  // Docker API may serialize its default pointer as null whereas current CLI
  // serializes false. Both leave OOM killing enabled; true is never normalized.
  if ([null,false].includes(oldHost.OomKillDisable) && [null,false].includes(newHost.OomKillDisable)) {
    oldHost.OomKillDisable = false; newHost.OomKillDisable = false;
  }
  for (const key of [...new Set([...Object.keys(oldHost), ...Object.keys(newHost)])].sort()) {
    // Field names, not configuration values, are safe to report for failed QA.
    assertSame(newHost[key], oldHost[key], `HOST_CONFIG_${key}`);
  }
  return { ok: true, stage: options.stage };
}
module.exports = { verifyCandidate };
