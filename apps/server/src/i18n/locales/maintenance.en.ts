/** English texts for the «maintenance» area (disk tests and RAID checks). See CONTRIBUTING.md > Translations. */
export const maintenance = {
  'error.testNotStarted': 'The test could not be started',
  'error.checkNotStarted': 'The check could not be started',
  'error.smartReadFailed': 'The SMART read failed',
  'detail.exitCode': 'code {code}',
  'note.noResultInTime': 'no result in the expected time',
  'note.diskIdle': 'the disk is not running the test and left no result',
} as const satisfies Record<string, string>;
