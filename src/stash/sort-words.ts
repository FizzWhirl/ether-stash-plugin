/** StashFlow's Performer sort keys in its words. */
const SORT_WORDS: Record<string, string> = {
  birthdate: "birth date", death_date: "death date", career_start: "career start", latest_scene: "latest Scene", debut: "debut",
  height: "height", weight: "weight", measurements: "measurements", penis_length: "penis length", tag_count: "number of tags",
  career_end: "career end", career_length: "career length", scenes_duration: "length of their scenes", scenes_size: "size of their scenes", galleries_count: "number of galleries",
  images_count: "number of images", play_count: "play count", last_played_at: "last played", o_counter: "O-count", last_o_at: "last O",
};

/** A Performer sort StashFlow asked for, in its words, for a refusal. */
export const sortInWords = (sort: string): string => SORT_WORDS[sort] ?? sort.replace(/_/g, " ");
