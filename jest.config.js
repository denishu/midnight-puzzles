module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/tests', '<rootDir>/core', '<rootDir>/games', '<rootDir>/bot'],
  testMatch: [
    '**/__tests__/**/*.ts',
    '**/?(*.)+(spec|test).ts'
  ],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }],
  },
  collectCoverageFrom: [
    'core/**/*.ts',
    'games/**/*.ts',
    'bot/**/*.ts',
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!**/dist/**'
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  setupFilesAfterEnv: ['<rootDir>/tests/setup.ts'],
  moduleNameMapper: {
    '^@core/(.*)$': '<rootDir>/core/$1',
    '^@games/(.*)$': '<rootDir>/games/$1',
    '^@data/(.*)$': '<rootDir>/data/$1',
    '^@bot/(.*)$': '<rootDir>/bot/$1'
  },
  testTimeout: 10000,
  // The Semantle suites each load the 137 MB vector file. With one worker per
  // CPU core, a full run peaked at ~4.5 GB and could exhaust RAM on a 16 GB
  // machine, making the suite crawl. Half the cores is faster and lighter.
  maxWorkers: '50%',
};