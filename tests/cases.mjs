// Answer-normalisation cases, shared by the unit tests and tests/db.mjs, which
// checks the SQL norm_answer() agrees with normAnswer() on every one.
export const NORM_CASES = [
  ['42', '42'], [' 42 ', '42'], ['042', '42'], ['0', '0'], ['000', '0'], ['-0', '0'],
  ['+7', '7'], ['-07', '-7'], ['2.50', '2.5'], ['2.0', '2'], ['.5', '0.5'], ['-0.50', '-0.5'],
  ['0.0', '0'], ['3/4', '3/4'], ['3 / 4', '3/4'], ['$12$', '12'], ['\u22125', '-5'],
  ['2\\sqrt{3}', '2\\sqrt{3}'], ['ABC', 'abc'], ['', ''], ['   ', ''], ['1,000', '1,000'],
  ['(1, 2)', '(1,2)'], ['007.10', '7.1'],
];

