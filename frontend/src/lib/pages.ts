/** Every page in the menu: address, name, what it is for. */
export const GROUPS: [string, [string, string, string][]][] = [
  ['Race week', [['/predictions', 'Predictions', 'Who wins next, and why'], ['/live', 'Live', 'Timing, chances and replays'], ['/calendar', 'Calendar', 'Dates in your time zone'], ['/news', 'News', 'Four sources in one place']]],
  ['Explore', [['/tracks', 'Tracks', 'Every circuit in 3D'], ['/drivers', 'Drivers', 'Everyone since 1950'], ['/standings', 'Standings', 'Any season, race by race'], ['/compare', 'Compare', 'Two drivers, head to head']]],
  ['Play', [['/play', 'Play', 'Pick a podium, beat the model'], ['/streak', 'Streak', 'A track a day, and your calendar'], ['/what-if', 'What if', 'Rewrite a championship']]],
  ['Engineering', [['/telemetry', 'Telemetry', 'Any lap, side by side'], ['/strategy', 'Race pace', 'Tyres, gaps and stops'], ['/car-lab', 'Car lab', 'Build a car, time a lap'], ['/tech', 'Tech', 'How the 2026 cars work']]],
]
