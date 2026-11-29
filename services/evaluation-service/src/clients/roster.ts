/**
 * Checks that roll numbers belong to students enrolled in a course.
 *
 * The roster is owned by the Academic Service, which is not built yet. Until it is, the
 * permissive implementation accepts every well-formed roll number (format and duplicates are
 * still checked by the upload code). The real implementation will call
 * GET /api/v1/academic/courses/:code/roster and slot in here without other changes.
 */
export interface RosterProvider {
  /** Returns the subset of `rollNos` that are NOT enrolled in `courseCode`. */
  findUnknown(courseCode: string, rollNos: string[]): Promise<string[]>;
}

export const permissiveRoster: RosterProvider = {
  findUnknown: () => Promise.resolve([]),
};
