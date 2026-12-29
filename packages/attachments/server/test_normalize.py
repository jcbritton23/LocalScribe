"""
Unit tests for text normalization utilities.
Tests unicode fixes, whitespace normalization, and text processing.
"""

import unittest
from .normalize import TextNormalizer, normalize, blocks, roman_to_int, header_sim, near


class TestTextNormalizer(unittest.TestCase):
    """Test cases for TextNormalizer class"""

    def setUp(self):
        """Set up test fixtures"""
        self.normalizer = TextNormalizer()

    def test_normalize_unicode_basic(self):
        """Test basic unicode normalization"""
        # Test smart quotes
        self.assertEqual(self.normalizer.normalize_unicode('"Hello"'), '"Hello"')
        self.assertEqual(self.normalizer.normalize_unicode('"Hello"'), '"Hello"')

        # Test dashes
        self.assertEqual(self.normalizer.normalize_unicode('test\u2013test'), 'test-test')
        self.assertEqual(self.normalizer.normalize_unicode('test\u2014test'), 'test-test')

    def test_normalize_whitespace(self):
        """Test whitespace normalization"""
        # Test multiple spaces
        self.assertEqual(self.normalizer.normalize_whitespace('hello   world'), 'hello world')

        # Test hyphenated line breaks
        self.assertEqual(self.normalizer.normalize_whitespace('test-\nword'), 'testword')

        # Test multiple newlines
        self.assertEqual(self.normalizer.normalize_whitespace('line1\n\n\nline2'), 'line1\n\nline2')

    def test_fix_number_formatting(self):
        """Test number formatting fixes"""
        # Test spaced numbers
        self.assertEqual(self.normalizer.fix_number_formatting('1 2 3'), '123')

        # Test commas in numbers
        self.assertEqual(self.normalizer.fix_number_formatting('1,234'), '1234')

        # Test decimal points
        self.assertEqual(self.normalizer.fix_number_formatting('1.2.3'), '1.23')

    def test_numeric_ocr_fix_is_contextual(self):
        """OCR number substitutions should only happen between digits"""
        self.assertEqual(self.normalizer.normalize_unicode('A12O3B'), 'A1203B')
        self.assertEqual(self.normalizer.normalize_unicode('"Hello"'), '"Hello"')

    def test_roman_to_int(self):
        """Test Roman numeral conversion"""
        self.assertEqual(self.normalizer.roman_to_int('i'), 1)
        self.assertEqual(self.normalizer.roman_to_int('IV'), 4)
        self.assertEqual(self.normalizer.roman_to_int('x'), 10)
        self.assertEqual(self.normalizer.roman_to_int('XX'), 20)
        self.assertIsNone(self.normalizer.roman_to_int('invalid'))

    def test_header_similarity(self):
        """Test header similarity calculation"""
        # Exact match
        self.assertEqual(self.normalizer.header_similarity('Test Header', 'Test Header'), 1.0)

        # Partial match
        sim = self.normalizer.header_similarity('WAIS-IV Scores', 'WAIS Scores')
        self.assertGreater(sim, 0.5)

        # No match
        sim = self.normalizer.header_similarity('PHQ-9', 'GAD-7')
        self.assertLess(sim, 0.5)

    def test_near_positions(self):
        """Test position proximity detection"""
        # Close positions
        self.assertTrue(self.normalizer.near((100, 100), (105, 105), 10))

        # Far positions
        self.assertFalse(self.normalizer.near((100, 100), (200, 200), 50))

        # Exact position
        self.assertTrue(self.normalizer.near((100, 100), (100, 100), 0))

    def test_normalize_combined(self):
        """Test full normalization pipeline"""
        text = '"Test\u2013text   1 2 3"'
        expected = '"Test-text 123"'
        self.assertEqual(self.normalizer.normalize(text), expected)

    def test_blocks_creation(self):
        """Test creation of normalized blocks"""
        by_page = {
            1: 'Page 1 content "with\u2013quotes"',
            2: 'Page 2 content 1 2 3',
            3: ''  # Empty page
        }

        result_blocks = self.normalizer.blocks(by_page)

        # Should have 2 blocks (empty page skipped)
        self.assertEqual(len(result_blocks), 2)

        # Check first block
        self.assertEqual(result_blocks[0].page, 1)
        self.assertIn('Page 1 content', result_blocks[0].text)
        self.assertIn('"with-quotes"', result_blocks[0].text)

        # Check second block
        self.assertEqual(result_blocks[1].page, 2)
        self.assertIn('Page 2 content', result_blocks[1].text)
        self.assertIn('123', result_blocks[1].text)


class TestConvenienceFunctions(unittest.TestCase):
    """Test convenience functions"""

    def test_normalize_function(self):
        """Test global normalize function"""
        result = normalize('"Test\u2013text   1 2 3"')
        expected = '"Test-text 123"'
        self.assertEqual(result, expected)

    def test_blocks_function(self):
        """Test global blocks function"""
        by_page = {1: 'Test content'}
        result = blocks(by_page)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].page, 1)

    def test_roman_to_int_function(self):
        """Test global roman_to_int function"""
        self.assertEqual(roman_to_int('V'), 5)
        self.assertIsNone(roman_to_int('invalid'))

    def test_header_sim_function(self):
        """Test global header_sim function"""
        sim = header_sim('Test', 'Test')
        self.assertEqual(sim, 1.0)

    def test_near_function(self):
        """Test global near function"""
        self.assertTrue(near((0, 0), (5, 5), 10))
        self.assertFalse(near((0, 0), (50, 50), 10))


if __name__ == '__main__':
    unittest.main()
