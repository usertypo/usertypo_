/**
 * Tile Type song list. Every melody here is a public-domain composition or
 * folk tune, written out for this game (not taken from any other game).
 *
 * notes: space-separated "Name[Octave][:length]". Length is in the song's
 *        base unit (1 = the shortest note in the song); default 1.
 *        "R[:length]" is a rest. The song's most common note length is one
 *        tile; longer notes and rests add one silent tile per extra unit.
 * minSpeed: slowest the tiles ever move on the first lap, in rows per second
 *           (one row = one base unit). Typing faster speeds the song up;
 *           each star and crown raises this floor (LAP_SPEED in game.js).
 * level: 1 easy, 2 medium, 3 hard (shown as dots in the song list).
 */
(function () {
    'use strict';

    window.usertypoTileTypeSongs = [
        {
            id: 'twinkle', name: 'Twinkle, Twinkle, Little Star', by: 'Traditional', level: 1, minSpeed: 1.6,
            notes: 'C5 C5 G5 G5 A5 A5 G5:2 F5 F5 E5 E5 D5 D5 C5:2 ' +
                'G5 G5 F5 F5 E5 E5 D5:2 G5 G5 F5 F5 E5 E5 D5:2 ' +
                'C5 C5 G5 G5 A5 A5 G5:2 F5 F5 E5 E5 D5 D5 C5:2',
        },
        {
            id: 'mary', name: 'Mary Had a Little Lamb', by: 'Traditional', level: 1, minSpeed: 1.6,
            notes: 'E5 D5 C5 D5 E5 E5 E5:2 D5 D5 D5:2 E5 G5 G5:2 ' +
                'E5 D5 C5 D5 E5 E5 E5 E5 D5 D5 E5 D5 C5:4',
        },
        {
            id: 'dolls-and-bear', name: 'Dolls and Bear Dancing', by: 'Traditional', level: 1, minSpeed: 1.9,
            notes: 'C5 D5 E5 F5 G5 G5 G5 F5 E5 F5 F5 F5 E5 D5 C5 E5 G5:2 ' +
                'C5 D5 E5 F5 G5 G5 G5 F5 E5 F5 F5 F5 E5 D5 C5 E5 C5:2 ' +
                'A5 A5 A5 G5 F5 G5 G5 G5 F5 E5 F5 F5 F5 E5 D5 C5 E5 G5:2 ' +
                'A5 A5 A5 G5 F5 G5 G5 G5 F5 E5 F5 F5 F5 E5 D5 C5 E5 C5:2',
        },
        {
            id: 'frere-jacques', name: 'Frère Jacques', by: 'Traditional', level: 1, minSpeed: 1.8,
            notes: 'C5:2 D5:2 E5:2 C5:2 C5:2 D5:2 E5:2 C5:2 E5:2 F5:2 G5:4 E5:2 F5:2 G5:4 ' +
                'G5 A5 G5 F5 E5:2 C5:2 G5 A5 G5 F5 E5:2 C5:2 C5:2 G4:2 C5:4 C5:2 G4:2 C5:4',
        },
        {
            id: 'clementine', name: 'Oh My Darling, Clementine', by: 'Traditional', level: 1, minSpeed: 1.8,
            notes: 'C5 C5 C5 G4:2 E5 E5 E5 C5:2 C5 E5 G5 G5 F5 E5 D5:3 ' +
                'D5 E5 F5 F5 E5 D5 E5 C5:2 C5 E5 D5 G4 B4 D5 C5:3 ' +
                'C5 C5 C5 G4:2 E5 E5 E5 C5:2 C5 E5 G5 G5 F5 E5 D5:3 ' +
                'D5 E5 F5 F5 E5 D5 E5 C5:2 C5 E5 D5 G4 B4 D5 C5:3',
        },
        {
            id: 'ode-to-joy', name: 'Ode to Joy', by: 'Beethoven', level: 1, minSpeed: 1.9,
            notes: 'E5:2 E5:2 F5:2 G5:2 G5:2 F5:2 E5:2 D5:2 C5:2 C5:2 D5:2 E5:2 E5:3 D5 D5:4 ' +
                'E5:2 E5:2 F5:2 G5:2 G5:2 F5:2 E5:2 D5:2 C5:2 C5:2 D5:2 E5:2 D5:3 C5 C5:4 ' +
                'D5:2 D5:2 E5:2 C5:2 D5:2 E5 F5 E5:2 C5:2 D5:2 E5 F5 E5:2 D5:2 C5:2 D5:2 G4:4 ' +
                'E5:2 E5:2 F5:2 G5:2 G5:2 F5:2 E5:2 D5:2 C5:2 C5:2 D5:2 E5:2 D5:3 C5 C5:4',
        },
        {
            id: 'jasmine', name: 'Jasmine Flower', by: 'Traditional (China)', level: 2, minSpeed: 2.0,
            notes: 'E5 E5 G5 A5 C6 C6 A5 G5 G5 A5 G5:2 ' +
                'E5 E5 G5 A5 C6 C6 A5 G5 G5 A5 G5:2 ' +
                'G5 G5 G5 E5 G5 A5 A5 G5:2 ' +
                'E5 D5 E5 G5 E5 D5 C5 C5 D5 C5:2',
        },
        {
            id: 'oh-susanna', name: 'Oh! Susanna', by: 'Stephen Foster', level: 2, minSpeed: 2.2,
            notes: 'C5 D5 E5 G5 G5 A5 G5 E5 C5 D5 E5 E5 D5 C5 D5:2 ' +
                'C5 D5 E5 G5 G5 A5 G5 E5 C5 D5 E5 E5 D5 D5 C5:2 ' +
                'F5:2 A5:2 A5:2 G5 G5 E5 C5 D5:2 ' +
                'C5 D5 E5 G5 G5 A5 G5 E5 C5 D5 E5 E5 D5 D5 C5:2',
        },
        {
            id: 'jingle-bells', name: 'Jingle Bells', by: 'James Lord Pierpont', level: 2, minSpeed: 2.1,
            notes: 'E5:2 E5:2 E5:4 E5:2 E5:2 E5:4 E5:2 G5:2 C5:3 D5 E5:8 ' +
                'F5:2 F5:2 F5:3 F5 F5:2 E5:2 E5:2 E5 E5 E5:2 D5:2 D5:2 E5:2 D5:4 G5:4 ' +
                'E5:2 E5:2 E5:4 E5:2 E5:2 E5:4 E5:2 G5:2 C5:3 D5 E5:8 ' +
                'F5:2 F5:2 F5:3 F5 F5:2 E5:2 E5:2 E5 E5 G5:2 G5:2 F5:2 D5:2 C5:8',
        },
        {
            id: 'minuet-in-g', name: 'Minuet in G', by: 'Christian Petzold', level: 2, minSpeed: 2.2,
            notes: 'D5:2 G4 A4 B4 C5 D5:2 G4:2 G4:2 E5:2 C5 D5 E5 F#5 G5:2 G4:2 G4:2 ' +
                'C5:2 D5 C5 B4 A4 B4:2 C5 B4 A4 G4 F#4:2 G4 A4 B4 G4 A4:6 ' +
                'D5:2 G4 A4 B4 C5 D5:2 G4:2 G4:2 E5:2 C5 D5 E5 F#5 G5:2 G4:2 G4:2 ' +
                'C5:2 D5 C5 B4 A4 B4:2 C5 B4 A4 G4 A4:2 B4 A4 G4 F#4 G4:6',
        },
        {
            id: 'greensleeves', name: 'Greensleeves', by: 'Traditional', level: 2, minSpeed: 2.1,
            notes: 'A4:2 C5:4 D5:2 E5:3 F5 E5:2 D5:4 B4:2 G4:3 A4 B4:2 C5:4 A4:2 ' +
                'A4:3 G#4 A4:2 B4:4 G#4:2 E4:4 A4:2 C5:4 D5:2 E5:3 F5 E5:2 D5:4 B4:2 ' +
                'G4:3 A4 B4:2 C5:3 B4 A4:2 G#4:3 F#4 G#4:2 A4:6',
        },
        {
            id: 'fur-elise', name: 'Für Elise', by: 'Beethoven', level: 3, minSpeed: 2.6,
            notes: 'E5 D#5 E5 D#5 E5 B4 D5 C5 A4:2 C4 E4 A4 B4:2 E4 G#4 B4 C5:2 ' +
                'E4 E5 D#5 E5 D#5 E5 B4 D5 C5 A4:2 C4 E4 A4 B4:2 E4 C5 B4 A4:2 ' +
                'B4 C5 D5 E5:3 G4 F5 E5 D5:3 F4 E5 D5 C5:3 E4 D5 C5 B4:2 ' +
                'E4 E5 D#5 E5 D#5 E5 B4 D5 C5 A4:2 C4 E4 A4 B4:2 E4 C5 B4 A4:4',
        },
        {
            id: 'mountain-king', name: 'In the Hall of the Mountain King', by: 'Edvard Grieg', level: 3, minSpeed: 2.6,
            notes: 'B3 C#4 D4 E4 F#4 D4 F#4:2 F4 C#4 F4:2 E4 C4 E4:2 ' +
                'B3 C#4 D4 E4 F#4 D4 F#4 B4 A4 F#4 D4 F#4 A4:4 ' +
                'B4 C#5 D5 E5 F#5 D5 F#5:2 F5 C#5 F5:2 E5 C5 E5:2 ' +
                'B4 C#5 D5 E5 F#5 D5 F#5 B5 A5 F#5 D5 F#5 A5:4',
        },
        {
            id: 'turkish-march', name: 'Turkish March', by: 'Mozart', level: 3, minSpeed: 2.9,
            notes: 'B4 A4 G#4 A4 C5:4 D5 C5 B4 C5 E5:4 F5 E5 D#5 E5 B5 A5 G#5 A5 B5 A5 G#5 A5 C6:4 ' +
                'A5:2 C6:2 B5:2 A5:2 G5:2 A5:2 B5:2 A5:2 G5:2 A5:2 B5:2 A5:2 G5:2 F#5:2 E5:4',
        },
    ];
})();
