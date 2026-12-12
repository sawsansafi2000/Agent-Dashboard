const message = [
  'NaturVitale is a quarantined secondary prototype and is not launchable.',
  'Its implementation is not part of the Agent Dashboard production build.',
].join(' ');

if (process.argv.includes('--block')) {
  console.error(message);
  process.exitCode = 1;
} else {
  console.log(message);
}
