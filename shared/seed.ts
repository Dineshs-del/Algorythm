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
  // 1. Strings (all 7 patterns, easy -> hard)
  { slug: 'valid-anagram', frontendId: 242, title: 'Valid Anagram', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Frequency Counting', tags: ['string', 'hash-table', 'sorting'] },
  { slug: 'ransom-note', frontendId: 383, title: 'Ransom Note', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Frequency Counting', tags: ['string', 'hash-table', 'counting'] },
  { slug: 'first-unique-character-in-a-string', frontendId: 387, title: 'First Unique Character in a String', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Frequency Counting', tags: ['string', 'hash-table', 'counting'] },
  { slug: 'group-anagrams', frontendId: 49, title: 'Group Anagrams', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Frequency Counting', tags: ['string', 'array', 'hash-table'] },
  { slug: 'reverse-string', frontendId: 344, title: 'Reverse String', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Two Pointers', tags: ['string', 'two-pointers'] },
  { slug: 'is-subsequence', frontendId: 392, title: 'Is Subsequence', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Two Pointers', tags: ['string', 'two-pointers'] },
  { slug: 'reverse-words-in-a-string', frontendId: 151, title: 'Reverse Words in a String', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Two Pointers', tags: ['string', 'two-pointers'] },
  { slug: 'string-compression', frontendId: 443, title: 'String Compression', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Two Pointers', tags: ['string', 'two-pointers'] },
  { slug: 'longest-substring-without-repeating-characters', frontendId: 3, title: 'Longest Substring Without Repeating Characters', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Sliding Window', tags: ['string', 'sliding-window', 'hash-table'] },
  { slug: 'longest-repeating-character-replacement', frontendId: 424, title: 'Longest Repeating Character Replacement', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Sliding Window', tags: ['string', 'sliding-window'] },
  { slug: 'find-all-anagrams-in-a-string', frontendId: 438, title: 'Find All Anagrams in a String', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Sliding Window', tags: ['string', 'sliding-window', 'hash-table'] },
  { slug: 'minimum-window-substring', frontendId: 76, title: 'Minimum Window Substring', difficulty: 'Hard', topicSlug: 'strings', pattern: 'Sliding Window', tags: ['string', 'sliding-window', 'hash-table'] },
  { slug: 'valid-palindrome', frontendId: 125, title: 'Valid Palindrome', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Palindromes', tags: ['string', 'two-pointers'] },
  { slug: 'valid-palindrome-ii', frontendId: 680, title: 'Valid Palindrome II', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Palindromes', tags: ['string', 'two-pointers', 'greedy'] },
  { slug: 'longest-palindromic-substring', frontendId: 5, title: 'Longest Palindromic Substring', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Palindromes', tags: ['string', 'dynamic-programming'] },
  { slug: 'palindromic-substrings', frontendId: 647, title: 'Palindromic Substrings', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Palindromes', tags: ['string', 'dynamic-programming'] },
  { slug: 'valid-parentheses', frontendId: 20, title: 'Valid Parentheses', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Stack-Based Parsing', tags: ['string', 'stack'] },
  { slug: 'decode-string', frontendId: 394, title: 'Decode String', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Stack-Based Parsing', tags: ['string', 'stack'] },
  { slug: 'simplify-path', frontendId: 71, title: 'Simplify Path', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Stack-Based Parsing', tags: ['string', 'stack'] },
  { slug: 'find-the-index-of-the-first-occurrence-in-a-string', frontendId: 28, title: 'Find the Index of the First Occurrence in a String', difficulty: 'Easy', topicSlug: 'strings', pattern: 'String Matching (KMP, Rabin-Karp)', tags: ['string', 'two-pointers', 'string-matching'] },
  { slug: 'repeated-substring-pattern', frontendId: 459, title: 'Repeated Substring Pattern', difficulty: 'Easy', topicSlug: 'strings', pattern: 'String Matching (KMP, Rabin-Karp)', tags: ['string', 'string-matching'] },
  { slug: 'repeated-string-match', frontendId: 686, title: 'Repeated String Match', difficulty: 'Medium', topicSlug: 'strings', pattern: 'String Matching (KMP, Rabin-Karp)', tags: ['string', 'string-matching'] },
  { slug: 'shortest-palindrome', frontendId: 214, title: 'Shortest Palindrome', difficulty: 'Hard', topicSlug: 'strings', pattern: 'String Matching (KMP, Rabin-Karp)', tags: ['string', 'string-matching', 'rolling-hash'] },
  { slug: 'longest-common-prefix', frontendId: 14, title: 'Longest Common Prefix', difficulty: 'Easy', topicSlug: 'strings', pattern: 'Trie', tags: ['string', 'trie'] },
  { slug: 'implement-trie-prefix-tree', frontendId: 208, title: 'Implement Trie (Prefix Tree)', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Trie', tags: ['string', 'trie', 'design'] },
  { slug: 'design-add-and-search-words-data-structure', frontendId: 211, title: 'Design Add and Search Words Data Structure', difficulty: 'Medium', topicSlug: 'strings', pattern: 'Trie', tags: ['string', 'trie', 'depth-first-search'] },
  { slug: 'word-search-ii', frontendId: 212, title: 'Word Search II', difficulty: 'Hard', topicSlug: 'strings', pattern: 'Trie', tags: ['string', 'trie', 'backtracking'] },

  // 2. Arrays and Hashing
  { slug: 'contains-duplicate', frontendId: 217, title: 'Contains Duplicate', difficulty: 'Easy', topicSlug: 'arrays-and-hashing', pattern: 'Hash Map', tags: ['array', 'hash-table'] },
  { slug: 'two-sum', frontendId: 1, title: 'Two Sum', difficulty: 'Easy', topicSlug: 'arrays-and-hashing', pattern: 'Hash Map', tags: ['array', 'hash-table'] },
  { slug: 'top-k-frequent-elements', frontendId: 347, title: 'Top K Frequent Elements', difficulty: 'Medium', topicSlug: 'arrays-and-hashing', pattern: 'Grouping', tags: ['array', 'hash-table', 'heap-priority-queue'] },
  { slug: 'product-of-array-except-self', frontendId: 238, title: 'Product of Array Except Self', difficulty: 'Medium', topicSlug: 'arrays-and-hashing', pattern: 'Prefix & Product', tags: ['array', 'prefix-sum'] },
  { slug: 'subarray-sum-equals-k', frontendId: 560, title: 'Subarray Sum Equals K', difficulty: 'Medium', topicSlug: 'arrays-and-hashing', pattern: 'Prefix & Product', tags: ['array', 'hash-table', 'prefix-sum'] },
  { slug: 'valid-sudoku', frontendId: 36, title: 'Valid Sudoku', difficulty: 'Medium', topicSlug: 'arrays-and-hashing', pattern: 'Hash Map', tags: ['array', 'hash-table', 'matrix'] },
  { slug: 'longest-consecutive-sequence', frontendId: 128, title: 'Longest Consecutive Sequence', difficulty: 'Medium', topicSlug: 'arrays-and-hashing', pattern: 'Sequence Scan', tags: ['array', 'hash-table', 'union-find'] },

  // 3. Two Pointers
  { slug: 'two-sum-ii-input-array-is-sorted', frontendId: 167, title: 'Two Sum II - Input Array Is Sorted', difficulty: 'Medium', topicSlug: 'two-pointers', pattern: 'Opposite Ends', tags: ['array', 'two-pointers'] },
  { slug: 'move-zeroes', frontendId: 283, title: 'Move Zeroes', difficulty: 'Easy', topicSlug: 'two-pointers', pattern: 'Partitioning', tags: ['array', 'two-pointers'] },
  { slug: '3sum', frontendId: 15, title: '3Sum', difficulty: 'Medium', topicSlug: 'two-pointers', pattern: 'Sorted Deduplication', tags: ['array', 'two-pointers', 'sorting'] },
  { slug: 'container-with-most-water', frontendId: 11, title: 'Container With Most Water', difficulty: 'Medium', topicSlug: 'two-pointers', pattern: 'Opposite Ends', tags: ['array', 'two-pointers', 'greedy'] },
  { slug: 'sort-colors', frontendId: 75, title: 'Sort Colors', difficulty: 'Medium', topicSlug: 'two-pointers', pattern: 'Partitioning', tags: ['array', 'two-pointers'] },
  { slug: 'trapping-rain-water', frontendId: 42, title: 'Trapping Rain Water', difficulty: 'Hard', topicSlug: 'two-pointers', pattern: 'Opposite Ends', tags: ['array', 'two-pointers', 'stack'] },

  // 4. Sliding Window
  { slug: 'best-time-to-buy-and-sell-stock', frontendId: 121, title: 'Best Time to Buy and Sell Stock', difficulty: 'Easy', topicSlug: 'sliding-window', pattern: 'Variable Window', tags: ['array', 'sliding-window', 'dynamic-programming'] },
  { slug: 'maximum-average-subarray-i', frontendId: 643, title: 'Maximum Average Subarray I', difficulty: 'Easy', topicSlug: 'sliding-window', pattern: 'Fixed Window', tags: ['array', 'sliding-window'] },
  { slug: 'permutation-in-string', frontendId: 567, title: 'Permutation in String', difficulty: 'Medium', topicSlug: 'sliding-window', pattern: 'Fixed Window', tags: ['string', 'sliding-window', 'hash-table'] },
  { slug: 'minimum-size-subarray-sum', frontendId: 209, title: 'Minimum Size Subarray Sum', difficulty: 'Medium', topicSlug: 'sliding-window', pattern: 'Variable Window', tags: ['array', 'sliding-window'] },
  { slug: 'fruit-into-baskets', frontendId: 904, title: 'Fruit Into Baskets', difficulty: 'Medium', topicSlug: 'sliding-window', pattern: 'Variable Window', tags: ['array', 'sliding-window', 'hash-table'] },
  { slug: 'sliding-window-maximum', frontendId: 239, title: 'Sliding Window Maximum', difficulty: 'Hard', topicSlug: 'sliding-window', pattern: 'Monotonic Deque', tags: ['array', 'sliding-window', 'monotonic-queue'] },

  // 5. Stack
  { slug: 'min-stack', frontendId: 155, title: 'Min Stack', difficulty: 'Medium', topicSlug: 'stack', pattern: 'Design', tags: ['stack', 'design'] },
  { slug: 'evaluate-reverse-polish-notation', frontendId: 150, title: 'Evaluate Reverse Polish Notation', difficulty: 'Medium', topicSlug: 'stack', pattern: 'Matching & Parsing', tags: ['stack', 'array', 'math'] },
  { slug: 'daily-temperatures', frontendId: 739, title: 'Daily Temperatures', difficulty: 'Medium', topicSlug: 'stack', pattern: 'Monotonic Stack', tags: ['stack', 'monotonic-stack', 'array'] },
  { slug: 'generate-parentheses', frontendId: 22, title: 'Generate Parentheses', difficulty: 'Medium', topicSlug: 'stack', pattern: 'Matching & Parsing', tags: ['string', 'backtracking', 'stack'] },
  { slug: 'car-fleet', frontendId: 853, title: 'Car Fleet', difficulty: 'Medium', topicSlug: 'stack', pattern: 'Monotonic Stack', tags: ['stack', 'monotonic-stack', 'sorting'] },
  { slug: 'largest-rectangle-in-histogram', frontendId: 84, title: 'Largest Rectangle in Histogram', difficulty: 'Hard', topicSlug: 'stack', pattern: 'Monotonic Stack', tags: ['stack', 'monotonic-stack', 'array'] },

  // 6. Binary Search
  { slug: 'binary-search', frontendId: 704, title: 'Binary Search', difficulty: 'Easy', topicSlug: 'binary-search', pattern: 'Classic Search', tags: ['array', 'binary-search'] },
  { slug: 'search-a-2d-matrix', frontendId: 74, title: 'Search a 2D Matrix', difficulty: 'Medium', topicSlug: 'binary-search', pattern: 'Classic Search', tags: ['array', 'binary-search', 'matrix'] },
  { slug: 'koko-eating-bananas', frontendId: 875, title: 'Koko Eating Bananas', difficulty: 'Medium', topicSlug: 'binary-search', pattern: 'Search on Answer', tags: ['array', 'binary-search'] },
  { slug: 'find-minimum-in-rotated-sorted-array', frontendId: 153, title: 'Find Minimum in Rotated Sorted Array', difficulty: 'Medium', topicSlug: 'binary-search', pattern: 'Rotated Arrays', tags: ['array', 'binary-search'] },
  { slug: 'search-in-rotated-sorted-array', frontendId: 33, title: 'Search in Rotated Sorted Array', difficulty: 'Medium', topicSlug: 'binary-search', pattern: 'Rotated Arrays', tags: ['array', 'binary-search'] },
  { slug: 'median-of-two-sorted-arrays', frontendId: 4, title: 'Median of Two Sorted Arrays', difficulty: 'Hard', topicSlug: 'binary-search', pattern: 'Search on Answer', tags: ['array', 'binary-search'] },

  // 7. Linked List
  { slug: 'reverse-linked-list', frontendId: 206, title: 'Reverse Linked List', difficulty: 'Easy', topicSlug: 'linked-list', pattern: 'Reversal', tags: ['linked-list', 'recursion'] },
  { slug: 'merge-two-sorted-lists', frontendId: 21, title: 'Merge Two Sorted Lists', difficulty: 'Easy', topicSlug: 'linked-list', pattern: 'Merge & Design', tags: ['linked-list', 'recursion'] },
  { slug: 'linked-list-cycle', frontendId: 141, title: 'Linked List Cycle', difficulty: 'Easy', topicSlug: 'linked-list', pattern: 'Fast & Slow Pointers', tags: ['linked-list', 'two-pointers'] },
  { slug: 'reorder-list', frontendId: 143, title: 'Reorder List', difficulty: 'Medium', topicSlug: 'linked-list', pattern: 'Reversal', tags: ['linked-list', 'two-pointers'] },
  { slug: 'remove-nth-node-from-end-of-list', frontendId: 19, title: 'Remove Nth Node From End of List', difficulty: 'Medium', topicSlug: 'linked-list', pattern: 'Fast & Slow Pointers', tags: ['linked-list', 'two-pointers'] },
  { slug: 'lru-cache', frontendId: 146, title: 'LRU Cache', difficulty: 'Medium', topicSlug: 'linked-list', pattern: 'Merge & Design', tags: ['linked-list', 'hash-table', 'design'] },
  { slug: 'merge-k-sorted-lists', frontendId: 23, title: 'Merge k Sorted Lists', difficulty: 'Hard', topicSlug: 'linked-list', pattern: 'Merge & Design', tags: ['linked-list', 'heap-priority-queue'] },

  // 8. Trees
  { slug: 'invert-binary-tree', frontendId: 226, title: 'Invert Binary Tree', difficulty: 'Easy', topicSlug: 'trees', pattern: 'DFS Traversal', tags: ['tree', 'depth-first-search'] },
  { slug: 'maximum-depth-of-binary-tree', frontendId: 104, title: 'Maximum Depth of Binary Tree', difficulty: 'Easy', topicSlug: 'trees', pattern: 'DFS Traversal', tags: ['tree', 'depth-first-search'] },
  { slug: 'diameter-of-binary-tree', frontendId: 543, title: 'Diameter of Binary Tree', difficulty: 'Easy', topicSlug: 'trees', pattern: 'DFS Traversal', tags: ['tree', 'depth-first-search'] },
  { slug: 'binary-tree-level-order-traversal', frontendId: 102, title: 'Binary Tree Level Order Traversal', difficulty: 'Medium', topicSlug: 'trees', pattern: 'BFS Level Order', tags: ['tree', 'breadth-first-search'] },
  { slug: 'validate-binary-search-tree', frontendId: 98, title: 'Validate Binary Search Tree', difficulty: 'Medium', topicSlug: 'trees', pattern: 'BST', tags: ['tree', 'binary-search-tree', 'depth-first-search'] },
  { slug: 'lowest-common-ancestor-of-a-binary-search-tree', frontendId: 235, title: 'Lowest Common Ancestor of a Binary Search Tree', difficulty: 'Medium', topicSlug: 'trees', pattern: 'BST', tags: ['tree', 'binary-search-tree'] },
  { slug: 'construct-binary-tree-from-preorder-and-inorder-traversal', frontendId: 105, title: 'Construct Binary Tree from Preorder and Inorder Traversal', difficulty: 'Medium', topicSlug: 'trees', pattern: 'Construction', tags: ['tree', 'array', 'hash-table'] },
  { slug: 'serialize-and-deserialize-binary-tree', frontendId: 297, title: 'Serialize and Deserialize Binary Tree', difficulty: 'Hard', topicSlug: 'trees', pattern: 'Construction', tags: ['tree', 'design', 'breadth-first-search'] },

  // 9. Heap
  { slug: 'kth-largest-element-in-a-stream', frontendId: 703, title: 'Kth Largest Element in a Stream', difficulty: 'Easy', topicSlug: 'heap', pattern: 'Top-K Elements', tags: ['heap-priority-queue', 'design'] },
  { slug: 'last-stone-weight', frontendId: 1046, title: 'Last Stone Weight', difficulty: 'Easy', topicSlug: 'heap', pattern: 'Scheduling', tags: ['heap-priority-queue', 'array'] },
  { slug: 'k-closest-points-to-origin', frontendId: 973, title: 'K Closest Points to Origin', difficulty: 'Medium', topicSlug: 'heap', pattern: 'Top-K Elements', tags: ['heap-priority-queue', 'geometry'] },
  { slug: 'kth-largest-element-in-an-array', frontendId: 215, title: 'Kth Largest Element in an Array', difficulty: 'Medium', topicSlug: 'heap', pattern: 'Top-K Elements', tags: ['heap-priority-queue', 'divide-and-conquer'] },
  { slug: 'task-scheduler', frontendId: 621, title: 'Task Scheduler', difficulty: 'Medium', topicSlug: 'heap', pattern: 'Scheduling', tags: ['heap-priority-queue', 'greedy'] },
  { slug: 'find-median-from-data-stream', frontendId: 295, title: 'Find Median from Data Stream', difficulty: 'Hard', topicSlug: 'heap', pattern: 'Two Heaps', tags: ['heap-priority-queue', 'design'] },

  // 10. Backtracking
  { slug: 'subsets', frontendId: 78, title: 'Subsets', difficulty: 'Medium', topicSlug: 'backtracking', pattern: 'Subsets & Combinations', tags: ['array', 'backtracking'] },
  { slug: 'combination-sum', frontendId: 39, title: 'Combination Sum', difficulty: 'Medium', topicSlug: 'backtracking', pattern: 'Subsets & Combinations', tags: ['array', 'backtracking'] },
  { slug: 'permutations', frontendId: 46, title: 'Permutations', difficulty: 'Medium', topicSlug: 'backtracking', pattern: 'Permutations', tags: ['array', 'backtracking'] },
  { slug: 'word-search', frontendId: 79, title: 'Word Search', difficulty: 'Medium', topicSlug: 'backtracking', pattern: 'Grid & Constraints', tags: ['array', 'backtracking', 'matrix'] },
  { slug: 'palindrome-partitioning', frontendId: 131, title: 'Palindrome Partitioning', difficulty: 'Medium', topicSlug: 'backtracking', pattern: 'Subsets & Combinations', tags: ['string', 'backtracking'] },
  { slug: 'n-queens', frontendId: 51, title: 'N-Queens', difficulty: 'Hard', topicSlug: 'backtracking', pattern: 'Grid & Constraints', tags: ['array', 'backtracking'] },

  // 11. Graphs
  { slug: 'flood-fill', frontendId: 733, title: 'Flood Fill', difficulty: 'Easy', topicSlug: 'graphs', pattern: 'Grid BFS/DFS', tags: ['graph', 'breadth-first-search', 'depth-first-search'] },
  { slug: 'number-of-islands', frontendId: 200, title: 'Number of Islands', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Grid BFS/DFS', tags: ['graph', 'breadth-first-search', 'depth-first-search'] },
  { slug: 'clone-graph', frontendId: 133, title: 'Clone Graph', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Grid BFS/DFS', tags: ['graph', 'hash-table', 'depth-first-search'] },
  { slug: 'rotting-oranges', frontendId: 994, title: 'Rotting Oranges', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Grid BFS/DFS', tags: ['graph', 'breadth-first-search', 'matrix'] },
  { slug: 'course-schedule', frontendId: 207, title: 'Course Schedule', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Topological Sort', tags: ['graph', 'topological-sort', 'depth-first-search'] },
  { slug: 'course-schedule-ii', frontendId: 210, title: 'Course Schedule II', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Topological Sort', tags: ['graph', 'topological-sort'] },
  { slug: 'network-delay-time', frontendId: 743, title: 'Network Delay Time', difficulty: 'Medium', topicSlug: 'graphs', pattern: 'Union Find & Shortest Path', tags: ['graph', 'shortest-path', 'heap-priority-queue'] },

  // 12. Dynamic Programming
  { slug: 'climbing-stairs', frontendId: 70, title: 'Climbing Stairs', difficulty: 'Easy', topicSlug: 'dynamic-programming', pattern: '1D DP', tags: ['dynamic-programming', 'memoization'] },
  { slug: 'house-robber', frontendId: 198, title: 'House Robber', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: '1D DP', tags: ['dynamic-programming', 'array'] },
  { slug: 'coin-change', frontendId: 322, title: 'Coin Change', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: 'Knapsack & Subsequence', tags: ['dynamic-programming', 'breadth-first-search'] },
  { slug: 'longest-increasing-subsequence', frontendId: 300, title: 'Longest Increasing Subsequence', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: 'Knapsack & Subsequence', tags: ['dynamic-programming', 'binary-search'] },
  { slug: 'unique-paths', frontendId: 62, title: 'Unique Paths', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: '2D Grid DP', tags: ['dynamic-programming', 'math'] },
  { slug: 'longest-common-subsequence', frontendId: 1143, title: 'Longest Common Subsequence', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: '2D Grid DP', tags: ['dynamic-programming', 'string'] },
  { slug: 'edit-distance', frontendId: 72, title: 'Edit Distance', difficulty: 'Medium', topicSlug: 'dynamic-programming', pattern: '2D Grid DP', tags: ['dynamic-programming', 'string'] },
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
