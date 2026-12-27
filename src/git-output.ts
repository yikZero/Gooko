/**
 * For git whose output is read, in a repository that is not Gooko's own: without the person's colours, and one name a line
 * (two tags of a commit came as one).
 */
export const PLAIN_OUTPUT = ["-c", "color.ui=false", "-c", "column.ui=never"] as const;
