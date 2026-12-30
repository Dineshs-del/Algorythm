import type { Difficulty, TopicDefinition } from './types.ts';

export interface SeedProblem {
  slug: string;
  frontendId: number;
  title: string;
  difficulty: Difficulty;
  topicSlug: string;
  pattern: string;
  tags: string[];
}

export const DEFAULT_TOPICS: TopicDefinition[] = [
  {
    topicSlug: 'strings',
    name: 'Strings',
    sortOrder: 1,
    patterns: [
      'Frequency Counting',
      'Two Pointers',
      'Sliding Window',
      'Palindromes',
      'Stack-Based Parsing',
      'String Matching (KMP, Rabin-Karp)',
      'Trie',
    ],
  },
  {
    topicSlug: 'arrays-and-hashing',
    name: 'Arrays and Hashing',
    sortOrder: 2,
    patterns: ['Hash Map', 'Grouping', 'Prefix & Product', 'Sequence Scan'],
  },
  {
    topicSlug: 'two-pointers',
    name: 'Two Pointers',
    sortOrder: 3,
    patterns: ['Opposite Ends', 'Sorted Deduplication', 'Partitioning'],
  },
  {
    topicSlug: 'sliding-window',
    name: 'Sliding Window',
    sortOrder: 4,
    patterns: ['Fixed Window', 'Variable Window', 'Monotonic Deque'],
  },
  {
    topicSlug: 'stack',
    name: 'Stack',
    sortOrder: 5,
    patterns: ['Matching & Parsing', 'Monotonic Stack', 'Design'],
  },
  {
    topicSlug: 'binary-search',
    name: 'Binary Search',
    sortOrder: 6,
    patterns: ['Classic Search', 'Rotated Arrays', 'Search on Answer'],
  },
  {
    topicSlug: 'linked-list',
    name: 'Linked List',
    sortOrder: 7,
    patterns: ['Reversal', 'Fast & Slow Pointers', 'Merge & Design'],
  },
  {
    topicSlug: 'trees',
    name: 'Trees',
    sortOrder: 8,
    patterns: ['DFS Traversal', 'BST', 'BFS Level Order', 'Construction'],
  },
  {
    topicSlug: 'heap',
    name: 'Heap',
    sortOrder: 9,
    patterns: ['Top-K Elements', 'Two Heaps', 'Scheduling'],
  },
  {
    topicSlug: 'backtracking',
    name: 'Backtracking',
    sortOrder: 10,
    patterns: ['Subsets & Combinations', 'Permutations', 'Grid & Constraints'],
  },
  {
    topicSlug: 'graphs',
    name: 'Graphs',
    sortOrder: 11,
    patterns: ['Grid BFS/DFS', 'Topological Sort', 'Union Find & Shortest Path'],
  },
  {
    topicSlug: 'dynamic-programming',
    name: 'Dynamic Programming',
    sortOrder: 12,
    patterns: ['1D DP', '2D Grid DP', 'Knapsack & Subsequence'],
  },
];

export const SEED_PROBLEMS: SeedProblem[] = [
  // 1. strings (27 verified free problems)
  { slug: "valid-anagram", frontendId: 242, title: "Valid Anagram", difficulty: "Easy", topicSlug: "strings", pattern: "Frequency Counting", tags: ["hash-table","string","sorting"] },
  { slug: "ransom-note", frontendId: 383, title: "Ransom Note", difficulty: "Easy", topicSlug: "strings", pattern: "Frequency Counting", tags: ["hash-table","string","counting"] },
  { slug: "first-unique-character-in-a-string", frontendId: 387, title: "First Unique Character in a String", difficulty: "Easy", topicSlug: "strings", pattern: "Frequency Counting", tags: ["hash-table","string","queue","counting"] },
  { slug: "group-anagrams", frontendId: 49, title: "Group Anagrams", difficulty: "Medium", topicSlug: "strings", pattern: "Frequency Counting", tags: ["array","hash-table","string","sorting"] },
  { slug: "reverse-string", frontendId: 344, title: "Reverse String", difficulty: "Easy", topicSlug: "strings", pattern: "Two Pointers", tags: ["two-pointers","string"] },
  { slug: "is-subsequence", frontendId: 392, title: "Is Subsequence", difficulty: "Easy", topicSlug: "strings", pattern: "Two Pointers", tags: ["two-pointers","string","dynamic-programming"] },
  { slug: "reverse-words-in-a-string", frontendId: 151, title: "Reverse Words in a String", difficulty: "Medium", topicSlug: "strings", pattern: "Two Pointers", tags: ["two-pointers","string"] },
  { slug: "string-compression", frontendId: 443, title: "String Compression", difficulty: "Medium", topicSlug: "strings", pattern: "Two Pointers", tags: ["two-pointers","string"] },
  { slug: "longest-substring-without-repeating-characters", frontendId: 3, title: "Longest Substring Without Repeating Characters", difficulty: "Medium", topicSlug: "strings", pattern: "Sliding Window", tags: ["hash-table","string","sliding-window"] },
  { slug: "longest-repeating-character-replacement", frontendId: 424, title: "Longest Repeating Character Replacement", difficulty: "Medium", topicSlug: "strings", pattern: "Sliding Window", tags: ["hash-table","string","sliding-window"] },
  { slug: "find-all-anagrams-in-a-string", frontendId: 438, title: "Find All Anagrams in a String", difficulty: "Medium", topicSlug: "strings", pattern: "Sliding Window", tags: ["hash-table","string","sliding-window"] },
  { slug: "minimum-window-substring", frontendId: 76, title: "Minimum Window Substring", difficulty: "Hard", topicSlug: "strings", pattern: "Sliding Window", tags: ["hash-table","string","sliding-window"] },
  { slug: "valid-palindrome", frontendId: 125, title: "Valid Palindrome", difficulty: "Easy", topicSlug: "strings", pattern: "Palindromes", tags: ["two-pointers","string"] },
  { slug: "valid-palindrome-ii", frontendId: 680, title: "Valid Palindrome II", difficulty: "Easy", topicSlug: "strings", pattern: "Palindromes", tags: ["two-pointers","string","greedy"] },
  { slug: "longest-palindromic-substring", frontendId: 5, title: "Longest Palindromic Substring", difficulty: "Medium", topicSlug: "strings", pattern: "Palindromes", tags: ["two-pointers","string","dynamic-programming","manacher"] },
  { slug: "palindromic-substrings", frontendId: 647, title: "Palindromic Substrings", difficulty: "Medium", topicSlug: "strings", pattern: "Palindromes", tags: ["two-pointers","string","dynamic-programming"] },
  { slug: "valid-parentheses", frontendId: 20, title: "Valid Parentheses", difficulty: "Easy", topicSlug: "strings", pattern: "Stack-Based Parsing", tags: ["string","stack","bracket-sequences"] },
  { slug: "decode-string", frontendId: 394, title: "Decode String", difficulty: "Medium", topicSlug: "strings", pattern: "Stack-Based Parsing", tags: ["string","stack","recursion"] },
  { slug: "simplify-path", frontendId: 71, title: "Simplify Path", difficulty: "Medium", topicSlug: "strings", pattern: "Stack-Based Parsing", tags: ["string","stack"] },
  { slug: "find-the-index-of-the-first-occurrence-in-a-string", frontendId: 28, title: "Find the Index of the First Occurrence in a String", difficulty: "Easy", topicSlug: "strings", pattern: "String Matching (KMP, Rabin-Karp)", tags: ["two-pointers","string","string-matching","z-algorithm","knuth-morris-pratt-algorithm","boyer-moore-string-search-algorithm"] },
  { slug: "repeated-substring-pattern", frontendId: 459, title: "Repeated Substring Pattern", difficulty: "Easy", topicSlug: "strings", pattern: "String Matching (KMP, Rabin-Karp)", tags: ["string","string-matching","z-algorithm","knuth-morris-pratt-algorithm"] },
  { slug: "repeated-string-match", frontendId: 686, title: "Repeated String Match", difficulty: "Medium", topicSlug: "strings", pattern: "String Matching (KMP, Rabin-Karp)", tags: ["string","string-matching","z-algorithm","knuth-morris-pratt-algorithm","boyer-moore-string-search-algorithm"] },
  { slug: "shortest-palindrome", frontendId: 214, title: "Shortest Palindrome", difficulty: "Hard", topicSlug: "strings", pattern: "String Matching (KMP, Rabin-Karp)", tags: ["string","rolling-hash","string-matching","hash-function","manacher","z-algorithm","knuth-morris-pratt-algorithm"] },
  { slug: "longest-common-prefix", frontendId: 14, title: "Longest Common Prefix", difficulty: "Easy", topicSlug: "strings", pattern: "Trie", tags: ["array","string","trie"] },
  { slug: "implement-trie-prefix-tree", frontendId: 208, title: "Implement Trie (Prefix Tree)", difficulty: "Medium", topicSlug: "strings", pattern: "Trie", tags: ["hash-table","string","design","trie"] },
  { slug: "design-add-and-search-words-data-structure", frontendId: 211, title: "Design Add and Search Words Data Structure", difficulty: "Medium", topicSlug: "strings", pattern: "Trie", tags: ["string","depth-first-search","design","trie"] },
  { slug: "word-search-ii", frontendId: 212, title: "Word Search II", difficulty: "Hard", topicSlug: "strings", pattern: "Trie", tags: ["array","string","backtracking","trie","matrix"] },

  // 2. arrays-and-hashing (13 verified free problems)
  { slug: "contains-duplicate", frontendId: 217, title: "Contains Duplicate", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","hash-table","sorting"] },
  { slug: "two-sum", frontendId: 1, title: "Two Sum", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","hash-table"] },
  { slug: "majority-element", frontendId: 169, title: "Majority Element", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","hash-table","divide-and-conquer","sorting","counting","boyer-moore-majority-vote-algorithm"] },
  { slug: "single-number", frontendId: 136, title: "Single Number", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","bit-manipulation"] },
  { slug: "missing-number", frontendId: 268, title: "Missing Number", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","hash-table","math","binary-search","bit-manipulation","sorting"] },
  { slug: "intersection-of-two-arrays", frontendId: 349, title: "Intersection of Two Arrays", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Grouping", tags: ["array","hash-table","two-pointers","binary-search","sorting"] },
  { slug: "find-pivot-index", frontendId: 724, title: "Find Pivot Index", difficulty: "Easy", topicSlug: "arrays-and-hashing", pattern: "Prefix & Product", tags: ["array","prefix-sum"] },
  { slug: "top-k-frequent-elements", frontendId: 347, title: "Top K Frequent Elements", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Grouping", tags: ["array","hash-table","divide-and-conquer","sorting","heap-priority-queue","bucket-sort","counting","quickselect"] },
  { slug: "product-of-array-except-self", frontendId: 238, title: "Product of Array Except Self", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Prefix & Product", tags: ["array","prefix-sum"] },
  { slug: "subarray-sum-equals-k", frontendId: 560, title: "Subarray Sum Equals K", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Prefix & Product", tags: ["array","hash-table","prefix-sum"] },
  { slug: "valid-sudoku", frontendId: 36, title: "Valid Sudoku", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Hash Map", tags: ["array","hash-table","matrix"] },
  { slug: "longest-consecutive-sequence", frontendId: 128, title: "Longest Consecutive Sequence", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Sequence Scan", tags: ["array","hash-table","union-find"] },
  { slug: "sort-an-array", frontendId: 912, title: "Sort an Array", difficulty: "Medium", topicSlug: "arrays-and-hashing", pattern: "Sequence Scan", tags: ["array","divide-and-conquer","sorting","heap-priority-queue","merge-sort","bucket-sort","radix-sort","counting-sort"] },

  // 3. two-pointers (13 verified free problems)
  { slug: "move-zeroes", frontendId: 283, title: "Move Zeroes", difficulty: "Easy", topicSlug: "two-pointers", pattern: "Partitioning", tags: ["array","two-pointers"] },
  { slug: "remove-duplicates-from-sorted-array", frontendId: 26, title: "Remove Duplicates from Sorted Array", difficulty: "Easy", topicSlug: "two-pointers", pattern: "Partitioning", tags: ["array","two-pointers"] },
  { slug: "remove-element", frontendId: 27, title: "Remove Element", difficulty: "Easy", topicSlug: "two-pointers", pattern: "Partitioning", tags: ["array","two-pointers"] },
  { slug: "squares-of-a-sorted-array", frontendId: 977, title: "Squares of a Sorted Array", difficulty: "Easy", topicSlug: "two-pointers", pattern: "Opposite Ends", tags: ["array","two-pointers","sorting"] },
  { slug: "merge-sorted-array", frontendId: 88, title: "Merge Sorted Array", difficulty: "Easy", topicSlug: "two-pointers", pattern: "Partitioning", tags: ["array","two-pointers","sorting"] },
  { slug: "two-sum-ii-input-array-is-sorted", frontendId: 167, title: "Two Sum II - Input Array Is Sorted", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Opposite Ends", tags: ["array","two-pointers","binary-search"] },
  { slug: "container-with-most-water", frontendId: 11, title: "Container With Most Water", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Opposite Ends", tags: ["array","two-pointers","greedy"] },
  { slug: "boats-to-save-people", frontendId: 881, title: "Boats to Save People", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Opposite Ends", tags: ["array","two-pointers","greedy","sorting","timsort"] },
  { slug: "3sum", frontendId: 15, title: "3Sum", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Sorted Deduplication", tags: ["array","two-pointers","sorting"] },
  { slug: "3sum-closest", frontendId: 16, title: "3Sum Closest", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Sorted Deduplication", tags: ["array","two-pointers","sorting"] },
  { slug: "4sum", frontendId: 18, title: "4Sum", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Sorted Deduplication", tags: ["array","two-pointers","sorting"] },
  { slug: "sort-colors", frontendId: 75, title: "Sort Colors", difficulty: "Medium", topicSlug: "two-pointers", pattern: "Partitioning", tags: ["array","two-pointers","sorting","quicksort","bubble-sort"] },
  { slug: "trapping-rain-water", frontendId: 42, title: "Trapping Rain Water", difficulty: "Hard", topicSlug: "two-pointers", pattern: "Opposite Ends", tags: ["array","two-pointers","dynamic-programming","stack","monotonic-stack"] },

  // 4. sliding-window (13 verified free problems)
  { slug: "best-time-to-buy-and-sell-stock", frontendId: 121, title: "Best Time to Buy and Sell Stock", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","dynamic-programming"] },
  { slug: "maximum-average-subarray-i", frontendId: 643, title: "Maximum Average Subarray I", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["array","sliding-window"] },
  { slug: "contains-duplicate-ii", frontendId: 219, title: "Contains Duplicate II", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["array","hash-table","sliding-window"] },
  { slug: "minimum-recolors-to-get-k-consecutive-black-blocks", frontendId: 2379, title: "Minimum Recolors to Get K Consecutive Black Blocks", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["string","sliding-window"] },
  { slug: "defuse-the-bomb", frontendId: 1652, title: "Defuse the Bomb", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["array","sliding-window"] },
  { slug: "longest-harmonious-subsequence", frontendId: 594, title: "Longest Harmonious Subsequence", difficulty: "Easy", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","hash-table","sliding-window","sorting","counting"] },
  { slug: "maximum-number-of-vowels-in-a-substring-of-given-length", frontendId: 1456, title: "Maximum Number of Vowels in a Substring of Given Length", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["string","sliding-window"] },
  { slug: "permutation-in-string", frontendId: 567, title: "Permutation in String", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Fixed Window", tags: ["hash-table","two-pointers","string","sliding-window"] },
  { slug: "minimum-size-subarray-sum", frontendId: 209, title: "Minimum Size Subarray Sum", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","binary-search","sliding-window","prefix-sum"] },
  { slug: "fruit-into-baskets", frontendId: 904, title: "Fruit Into Baskets", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","hash-table","sliding-window"] },
  { slug: "max-consecutive-ones-iii", frontendId: 1004, title: "Max Consecutive Ones III", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","binary-search","sliding-window","prefix-sum"] },
  { slug: "subarray-product-less-than-k", frontendId: 713, title: "Subarray Product Less Than K", difficulty: "Medium", topicSlug: "sliding-window", pattern: "Variable Window", tags: ["array","binary-search","sliding-window","prefix-sum"] },
  { slug: "sliding-window-maximum", frontendId: 239, title: "Sliding Window Maximum", difficulty: "Hard", topicSlug: "sliding-window", pattern: "Monotonic Deque", tags: ["array","queue","sliding-window","heap-priority-queue","monotonic-queue","range-minimum-maximum-query"] },

  // 5. stack (12 verified free problems)
  { slug: "baseball-game", frontendId: 682, title: "Baseball Game", difficulty: "Easy", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["array","stack","simulation"] },
  { slug: "backspace-string-compare", frontendId: 844, title: "Backspace String Compare", difficulty: "Easy", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["two-pointers","string","stack","simulation"] },
  { slug: "remove-all-adjacent-duplicates-in-string", frontendId: 1047, title: "Remove All Adjacent Duplicates In String", difficulty: "Easy", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["string","stack"] },
  { slug: "next-greater-element-i", frontendId: 496, title: "Next Greater Element I", difficulty: "Easy", topicSlug: "stack", pattern: "Monotonic Stack", tags: ["array","hash-table","stack","monotonic-stack"] },
  { slug: "implement-queue-using-stacks", frontendId: 232, title: "Implement Queue using Stacks", difficulty: "Easy", topicSlug: "stack", pattern: "Design", tags: ["stack","design","queue"] },
  { slug: "min-stack", frontendId: 155, title: "Min Stack", difficulty: "Medium", topicSlug: "stack", pattern: "Design", tags: ["stack","design"] },
  { slug: "evaluate-reverse-polish-notation", frontendId: 150, title: "Evaluate Reverse Polish Notation", difficulty: "Medium", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["array","math","stack"] },
  { slug: "generate-parentheses", frontendId: 22, title: "Generate Parentheses", difficulty: "Medium", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["string","dynamic-programming","backtracking","bracket-sequences"] },
  { slug: "daily-temperatures", frontendId: 739, title: "Daily Temperatures", difficulty: "Medium", topicSlug: "stack", pattern: "Monotonic Stack", tags: ["array","stack","monotonic-stack"] },
  { slug: "car-fleet", frontendId: 853, title: "Car Fleet", difficulty: "Medium", topicSlug: "stack", pattern: "Monotonic Stack", tags: ["array","stack","sorting","monotonic-stack"] },
  { slug: "asteroid-collision", frontendId: 735, title: "Asteroid Collision", difficulty: "Medium", topicSlug: "stack", pattern: "Matching & Parsing", tags: ["array","stack","simulation"] },
  { slug: "largest-rectangle-in-histogram", frontendId: 84, title: "Largest Rectangle in Histogram", difficulty: "Hard", topicSlug: "stack", pattern: "Monotonic Stack", tags: ["array","stack","monotonic-stack","range-minimum-maximum-query"] },

  // 6. binary-search (13 verified free problems)
  { slug: "binary-search", frontendId: 704, title: "Binary Search", difficulty: "Easy", topicSlug: "binary-search", pattern: "Classic Search", tags: ["array","binary-search"] },
  { slug: "search-insert-position", frontendId: 35, title: "Search Insert Position", difficulty: "Easy", topicSlug: "binary-search", pattern: "Classic Search", tags: ["array","binary-search"] },
  { slug: "first-bad-version", frontendId: 278, title: "First Bad Version", difficulty: "Easy", topicSlug: "binary-search", pattern: "Classic Search", tags: ["binary-search","interactive"] },
  { slug: "guess-number-higher-or-lower", frontendId: 374, title: "Guess Number Higher or Lower", difficulty: "Easy", topicSlug: "binary-search", pattern: "Classic Search", tags: ["binary-search","interactive"] },
  { slug: "sqrtx", frontendId: 69, title: "Sqrt(x)", difficulty: "Easy", topicSlug: "binary-search", pattern: "Search on Answer", tags: ["math","binary-search","newtons-method"] },
  { slug: "search-a-2d-matrix", frontendId: 74, title: "Search a 2D Matrix", difficulty: "Medium", topicSlug: "binary-search", pattern: "Classic Search", tags: ["array","binary-search","matrix"] },
  { slug: "koko-eating-bananas", frontendId: 875, title: "Koko Eating Bananas", difficulty: "Medium", topicSlug: "binary-search", pattern: "Search on Answer", tags: ["array","binary-search"] },
  { slug: "capacity-to-ship-packages-within-d-days", frontendId: 1011, title: "Capacity To Ship Packages Within D Days", difficulty: "Medium", topicSlug: "binary-search", pattern: "Search on Answer", tags: ["array","binary-search"] },
  { slug: "find-minimum-in-rotated-sorted-array", frontendId: 153, title: "Find Minimum in Rotated Sorted Array", difficulty: "Medium", topicSlug: "binary-search", pattern: "Rotated Arrays", tags: ["array","binary-search"] },
  { slug: "search-in-rotated-sorted-array", frontendId: 33, title: "Search in Rotated Sorted Array", difficulty: "Medium", topicSlug: "binary-search", pattern: "Rotated Arrays", tags: ["array","binary-search"] },
  { slug: "find-peak-element", frontendId: 162, title: "Find Peak Element", difficulty: "Medium", topicSlug: "binary-search", pattern: "Classic Search", tags: ["array","binary-search"] },
  { slug: "time-based-key-value-store", frontendId: 981, title: "Time Based Key-Value Store", difficulty: "Medium", topicSlug: "binary-search", pattern: "Classic Search", tags: ["hash-table","string","binary-search","design"] },
  { slug: "median-of-two-sorted-arrays", frontendId: 4, title: "Median of Two Sorted Arrays", difficulty: "Hard", topicSlug: "binary-search", pattern: "Search on Answer", tags: ["array","binary-search","divide-and-conquer"] },

  // 7. linked-list (13 verified free problems)
  { slug: "reverse-linked-list", frontendId: 206, title: "Reverse Linked List", difficulty: "Easy", topicSlug: "linked-list", pattern: "Reversal", tags: ["linked-list","recursion"] },
  { slug: "merge-two-sorted-lists", frontendId: 21, title: "Merge Two Sorted Lists", difficulty: "Easy", topicSlug: "linked-list", pattern: "Merge & Design", tags: ["linked-list","recursion"] },
  { slug: "linked-list-cycle", frontendId: 141, title: "Linked List Cycle", difficulty: "Easy", topicSlug: "linked-list", pattern: "Fast & Slow Pointers", tags: ["hash-table","linked-list","two-pointers","floyds-cycle-finding-algorithm"] },
  { slug: "middle-of-the-linked-list", frontendId: 876, title: "Middle of the Linked List", difficulty: "Easy", topicSlug: "linked-list", pattern: "Fast & Slow Pointers", tags: ["linked-list","two-pointers"] },
  { slug: "palindrome-linked-list", frontendId: 234, title: "Palindrome Linked List", difficulty: "Easy", topicSlug: "linked-list", pattern: "Reversal", tags: ["linked-list","two-pointers","stack","recursion"] },
  { slug: "remove-duplicates-from-sorted-list", frontendId: 83, title: "Remove Duplicates from Sorted List", difficulty: "Easy", topicSlug: "linked-list", pattern: "Merge & Design", tags: ["linked-list"] },
  { slug: "intersection-of-two-linked-lists", frontendId: 160, title: "Intersection of Two Linked Lists", difficulty: "Easy", topicSlug: "linked-list", pattern: "Fast & Slow Pointers", tags: ["hash-table","linked-list","two-pointers"] },
  { slug: "remove-nth-node-from-end-of-list", frontendId: 19, title: "Remove Nth Node From End of List", difficulty: "Medium", topicSlug: "linked-list", pattern: "Fast & Slow Pointers", tags: ["linked-list","two-pointers"] },
  { slug: "swap-nodes-in-pairs", frontendId: 24, title: "Swap Nodes in Pairs", difficulty: "Medium", topicSlug: "linked-list", pattern: "Reversal", tags: ["linked-list","recursion"] },
  { slug: "reorder-list", frontendId: 143, title: "Reorder List", difficulty: "Medium", topicSlug: "linked-list", pattern: "Reversal", tags: ["linked-list","two-pointers","stack","recursion"] },
  { slug: "add-two-numbers", frontendId: 2, title: "Add Two Numbers", difficulty: "Medium", topicSlug: "linked-list", pattern: "Merge & Design", tags: ["linked-list","math","recursion"] },
  { slug: "lru-cache", frontendId: 146, title: "LRU Cache", difficulty: "Medium", topicSlug: "linked-list", pattern: "Merge & Design", tags: ["hash-table","linked-list","design","doubly-linked-list"] },
  { slug: "merge-k-sorted-lists", frontendId: 23, title: "Merge k Sorted Lists", difficulty: "Hard", topicSlug: "linked-list", pattern: "Merge & Design", tags: ["linked-list","divide-and-conquer","heap-priority-queue","merge-sort","tournament-sort"] },

  // 8. trees (14 verified free problems)
  { slug: "invert-binary-tree", frontendId: 226, title: "Invert Binary Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","breadth-first-search","binary-tree"] },
  { slug: "maximum-depth-of-binary-tree", frontendId: 104, title: "Maximum Depth of Binary Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","breadth-first-search","binary-tree"] },
  { slug: "diameter-of-binary-tree", frontendId: 543, title: "Diameter of Binary Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","binary-tree","dp-on-trees"] },
  { slug: "same-tree", frontendId: 100, title: "Same Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","breadth-first-search","binary-tree"] },
  { slug: "symmetric-tree", frontendId: 101, title: "Symmetric Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","breadth-first-search","binary-tree"] },
  { slug: "balanced-binary-tree", frontendId: 110, title: "Balanced Binary Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","binary-tree"] },
  { slug: "subtree-of-another-tree", frontendId: 572, title: "Subtree of Another Tree", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","string-matching","binary-tree","hash-function"] },
  { slug: "path-sum", frontendId: 112, title: "Path Sum", difficulty: "Easy", topicSlug: "trees", pattern: "DFS Traversal", tags: ["tree","depth-first-search","breadth-first-search","binary-tree"] },
  { slug: "binary-tree-level-order-traversal", frontendId: 102, title: "Binary Tree Level Order Traversal", difficulty: "Medium", topicSlug: "trees", pattern: "BFS Level Order", tags: ["tree","breadth-first-search","binary-tree"] },
  { slug: "validate-binary-search-tree", frontendId: 98, title: "Validate Binary Search Tree", difficulty: "Medium", topicSlug: "trees", pattern: "BST", tags: ["tree","depth-first-search","binary-search-tree","binary-tree"] },
  { slug: "lowest-common-ancestor-of-a-binary-search-tree", frontendId: 235, title: "Lowest Common Ancestor of a Binary Search Tree", difficulty: "Medium", topicSlug: "trees", pattern: "BST", tags: ["tree","depth-first-search","binary-search-tree","binary-tree","binary-lifting","lowest-common-ancestor"] },
  { slug: "kth-smallest-element-in-a-bst", frontendId: 230, title: "Kth Smallest Element in a BST", difficulty: "Medium", topicSlug: "trees", pattern: "BST", tags: ["tree","depth-first-search","binary-search-tree","binary-tree"] },
  { slug: "construct-binary-tree-from-preorder-and-inorder-traversal", frontendId: 105, title: "Construct Binary Tree from Preorder and Inorder Traversal", difficulty: "Medium", topicSlug: "trees", pattern: "Construction", tags: ["array","hash-table","divide-and-conquer","tree","binary-tree"] },
  { slug: "serialize-and-deserialize-binary-tree", frontendId: 297, title: "Serialize and Deserialize Binary Tree", difficulty: "Hard", topicSlug: "trees", pattern: "Construction", tags: ["string","tree","depth-first-search","breadth-first-search","design","binary-tree"] },

  // 9. heap (13 verified free problems)
  { slug: "kth-largest-element-in-a-stream", frontendId: 703, title: "Kth Largest Element in a Stream", difficulty: "Easy", topicSlug: "heap", pattern: "Top-K Elements", tags: ["tree","design","binary-search-tree","heap-priority-queue","binary-tree","data-stream"] },
  { slug: "last-stone-weight", frontendId: 1046, title: "Last Stone Weight", difficulty: "Easy", topicSlug: "heap", pattern: "Scheduling", tags: ["array","heap-priority-queue"] },
  { slug: "maximum-product-of-two-elements-in-an-array", frontendId: 1464, title: "Maximum Product of Two Elements in an Array", difficulty: "Easy", topicSlug: "heap", pattern: "Top-K Elements", tags: ["array","sorting","heap-priority-queue"] },
  { slug: "relative-ranks", frontendId: 506, title: "Relative Ranks", difficulty: "Easy", topicSlug: "heap", pattern: "Top-K Elements", tags: ["array","sorting","heap-priority-queue"] },
  { slug: "take-gifts-from-the-richest-pile", frontendId: 2558, title: "Take Gifts From the Richest Pile", difficulty: "Easy", topicSlug: "heap", pattern: "Scheduling", tags: ["array","heap-priority-queue","simulation"] },
  { slug: "k-closest-points-to-origin", frontendId: 973, title: "K Closest Points to Origin", difficulty: "Medium", topicSlug: "heap", pattern: "Top-K Elements", tags: ["array","math","divide-and-conquer","geometry","sorting","heap-priority-queue","quickselect","k-d-tree"] },
  { slug: "kth-largest-element-in-an-array", frontendId: 215, title: "Kth Largest Element in an Array", difficulty: "Medium", topicSlug: "heap", pattern: "Top-K Elements", tags: ["array","divide-and-conquer","sorting","heap-priority-queue","quickselect"] },
  { slug: "sort-characters-by-frequency", frontendId: 451, title: "Sort Characters By Frequency", difficulty: "Medium", topicSlug: "heap", pattern: "Top-K Elements", tags: ["hash-table","string","sorting","heap-priority-queue","bucket-sort","counting"] },
  { slug: "top-k-frequent-words", frontendId: 692, title: "Top K Frequent Words", difficulty: "Medium", topicSlug: "heap", pattern: "Top-K Elements", tags: ["array","hash-table","string","trie","sorting","heap-priority-queue","bucket-sort","counting"] },
  { slug: "task-scheduler", frontendId: 621, title: "Task Scheduler", difficulty: "Medium", topicSlug: "heap", pattern: "Scheduling", tags: ["array","hash-table","greedy","sorting","heap-priority-queue","counting"] },
  { slug: "reorganize-string", frontendId: 767, title: "Reorganize String", difficulty: "Medium", topicSlug: "heap", pattern: "Scheduling", tags: ["hash-table","string","greedy","sorting","heap-priority-queue","counting"] },
  { slug: "find-k-pairs-with-smallest-sums", frontendId: 373, title: "Find K Pairs with Smallest Sums", difficulty: "Medium", topicSlug: "heap", pattern: "Two Heaps", tags: ["array","heap-priority-queue"] },
  { slug: "find-median-from-data-stream", frontendId: 295, title: "Find Median from Data Stream", difficulty: "Hard", topicSlug: "heap", pattern: "Two Heaps", tags: ["two-pointers","design","sorting","heap-priority-queue","data-stream"] },

  // 10. backtracking (13 verified free problems)
  { slug: "binary-tree-paths", frontendId: 257, title: "Binary Tree Paths", difficulty: "Easy", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["string","backtracking","tree","depth-first-search","binary-tree"] },
  { slug: "sum-of-all-subset-xor-totals", frontendId: 1863, title: "Sum of All Subset XOR Totals", difficulty: "Easy", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["array","math","backtracking","bit-manipulation","combinatorics","enumeration"] },
  { slug: "binary-watch", frontendId: 401, title: "Binary Watch", difficulty: "Easy", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["backtracking","bit-manipulation"] },
  { slug: "subsets", frontendId: 78, title: "Subsets", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["array","backtracking","bit-manipulation"] },
  { slug: "subsets-ii", frontendId: 90, title: "Subsets II", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["array","backtracking","bit-manipulation"] },
  { slug: "combinations", frontendId: 77, title: "Combinations", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["backtracking"] },
  { slug: "combination-sum", frontendId: 39, title: "Combination Sum", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["array","backtracking"] },
  { slug: "combination-sum-ii", frontendId: 40, title: "Combination Sum II", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["array","backtracking"] },
  { slug: "permutations", frontendId: 46, title: "Permutations", difficulty: "Medium", topicSlug: "backtracking", pattern: "Permutations", tags: ["array","backtracking"] },
  { slug: "letter-combinations-of-a-phone-number", frontendId: 17, title: "Letter Combinations of a Phone Number", difficulty: "Medium", topicSlug: "backtracking", pattern: "Permutations", tags: ["hash-table","string","backtracking"] },
  { slug: "word-search", frontendId: 79, title: "Word Search", difficulty: "Medium", topicSlug: "backtracking", pattern: "Grid & Constraints", tags: ["array","string","backtracking","depth-first-search","matrix"] },
  { slug: "palindrome-partitioning", frontendId: 131, title: "Palindrome Partitioning", difficulty: "Medium", topicSlug: "backtracking", pattern: "Subsets & Combinations", tags: ["string","dynamic-programming","backtracking"] },
  { slug: "n-queens", frontendId: 51, title: "N-Queens", difficulty: "Hard", topicSlug: "backtracking", pattern: "Grid & Constraints", tags: ["array","backtracking","algorithm-x"] },

  // 11. graphs (14 verified free problems)
  { slug: "flood-fill", frontendId: 733, title: "Flood Fill", difficulty: "Easy", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","depth-first-search","breadth-first-search","matrix"] },
  { slug: "find-if-path-exists-in-graph", frontendId: 1971, title: "Find if Path Exists in Graph", difficulty: "Easy", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["depth-first-search","breadth-first-search","union-find","graph"] },
  { slug: "find-the-town-judge", frontendId: 997, title: "Find the Town Judge", difficulty: "Easy", topicSlug: "graphs", pattern: "Topological Sort", tags: ["array","hash-table","graph"] },
  { slug: "find-center-of-star-graph", frontendId: 1791, title: "Find Center of Star Graph", difficulty: "Easy", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["graph"] },
  { slug: "island-perimeter", frontendId: 463, title: "Island Perimeter", difficulty: "Easy", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","depth-first-search","breadth-first-search","matrix"] },
  { slug: "number-of-islands", frontendId: 200, title: "Number of Islands", difficulty: "Medium", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","depth-first-search","breadth-first-search","union-find","matrix"] },
  { slug: "max-area-of-island", frontendId: 695, title: "Max Area of Island", difficulty: "Medium", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","depth-first-search","breadth-first-search","union-find","matrix"] },
  { slug: "clone-graph", frontendId: 133, title: "Clone Graph", difficulty: "Medium", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["hash-table","depth-first-search","breadth-first-search","graph"] },
  { slug: "rotting-oranges", frontendId: 994, title: "Rotting Oranges", difficulty: "Medium", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","breadth-first-search","matrix"] },
  { slug: "pacific-atlantic-water-flow", frontendId: 417, title: "Pacific Atlantic Water Flow", difficulty: "Medium", topicSlug: "graphs", pattern: "Grid BFS/DFS", tags: ["array","depth-first-search","breadth-first-search","matrix"] },
  { slug: "number-of-provinces", frontendId: 547, title: "Number of Provinces", difficulty: "Medium", topicSlug: "graphs", pattern: "Union Find & Shortest Path", tags: ["depth-first-search","breadth-first-search","union-find","graph"] },
  { slug: "course-schedule", frontendId: 207, title: "Course Schedule", difficulty: "Medium", topicSlug: "graphs", pattern: "Topological Sort", tags: ["depth-first-search","breadth-first-search","graph","topological-sort","directed-acyclic-graph"] },
  { slug: "course-schedule-ii", frontendId: 210, title: "Course Schedule II", difficulty: "Medium", topicSlug: "graphs", pattern: "Topological Sort", tags: ["depth-first-search","breadth-first-search","graph","topological-sort"] },
  { slug: "network-delay-time", frontendId: 743, title: "Network Delay Time", difficulty: "Medium", topicSlug: "graphs", pattern: "Union Find & Shortest Path", tags: ["depth-first-search","breadth-first-search","graph","heap-priority-queue","shortest-path","dijkstra"] },

  // 12. dynamic-programming (15 verified free problems)
  { slug: "climbing-stairs", frontendId: 70, title: "Climbing Stairs", difficulty: "Easy", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["math","dynamic-programming","memoization"] },
  { slug: "min-cost-climbing-stairs", frontendId: 746, title: "Min Cost Climbing Stairs", difficulty: "Easy", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["array","dynamic-programming"] },
  { slug: "fibonacci-number", frontendId: 509, title: "Fibonacci Number", difficulty: "Easy", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["math","dynamic-programming","recursion","memoization"] },
  { slug: "n-th-tribonacci-number", frontendId: 1137, title: "N-th Tribonacci Number", difficulty: "Easy", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["math","dynamic-programming","memoization"] },
  { slug: "pascals-triangle", frontendId: 118, title: "Pascal's Triangle", difficulty: "Easy", topicSlug: "dynamic-programming", pattern: "2D Grid DP", tags: ["array","dynamic-programming"] },
  { slug: "house-robber", frontendId: 198, title: "House Robber", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["array","dynamic-programming"] },
  { slug: "house-robber-ii", frontendId: 213, title: "House Robber II", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["array","dynamic-programming"] },
  { slug: "maximum-subarray", frontendId: 53, title: "Maximum Subarray", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["array","divide-and-conquer","dynamic-programming"] },
  { slug: "coin-change", frontendId: 322, title: "Coin Change", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "Knapsack & Subsequence", tags: ["array","dynamic-programming","breadth-first-search","knapsack-problem","complete-knapsack"] },
  { slug: "partition-equal-subset-sum", frontendId: 416, title: "Partition Equal Subset Sum", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "Knapsack & Subsequence", tags: ["array","dynamic-programming","knapsack-problem","0-1-knapsack"] },
  { slug: "word-break", frontendId: 139, title: "Word Break", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "1D DP", tags: ["array","hash-table","string","dynamic-programming","trie","memoization","brute-force-search"] },
  { slug: "longest-increasing-subsequence", frontendId: 300, title: "Longest Increasing Subsequence", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "Knapsack & Subsequence", tags: ["array","binary-search","dynamic-programming","longest-increasing-subsequence"] },
  { slug: "unique-paths", frontendId: 62, title: "Unique Paths", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "2D Grid DP", tags: ["math","dynamic-programming","combinatorics"] },
  { slug: "longest-common-subsequence", frontendId: 1143, title: "Longest Common Subsequence", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "2D Grid DP", tags: ["string","dynamic-programming","longest-common-subsequence"] },
  { slug: "edit-distance", frontendId: 72, title: "Edit Distance", difficulty: "Medium", topicSlug: "dynamic-programming", pattern: "2D Grid DP", tags: ["string","dynamic-programming"] },

];

export const TOPIC_TAG_ALIASES: Record<string, string[]> = {
  strings: ['string', 'trie', 'string-matching', 'rolling-hash'],
  'arrays-and-hashing': ['array', 'hash-table', 'prefix-sum'],
  'two-pointers': ['two-pointers'],
  'sliding-window': ['sliding-window'],
  stack: ['stack', 'monotonic-stack'],
  'binary-search': ['binary-search'],
  'linked-list': ['linked-list'],
  trees: ['tree', 'binary-tree', 'binary-search-tree'],
  heap: ['heap-priority-queue'],
  backtracking: ['backtracking'],
  graphs: ['graph', 'breadth-first-search', 'depth-first-search', 'topological-sort', 'union-find'],
  'dynamic-programming': ['dynamic-programming', 'memoization'],
};

export function resolveTopicSlug(input: string): string | null {
  const normalized = input.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  for (const topic of DEFAULT_TOPICS) {
    if (topic.topicSlug === normalized) return topic.topicSlug;
    if (topic.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') === normalized) return topic.topicSlug;
  }
  const aliases: Record<string, string> = {
    string: 'strings',
    array: 'arrays-and-hashing',
    arrays: 'arrays-and-hashing',
    hashing: 'arrays-and-hashing',
    'hash-table': 'arrays-and-hashing',
    dp: 'dynamic-programming',
    'dynamic-prog': 'dynamic-programming',
    graph: 'graphs',
    tree: 'trees',
    bst: 'trees',
    heaps: 'heap',
    'priority-queue': 'heap',
    'linked-lists': 'linked-list',
    stacks: 'stack',
    'two-pointer': 'two-pointers',
    'sliding-windows': 'sliding-window',
  };
  return aliases[normalized] ?? null;
}
