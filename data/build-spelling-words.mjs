// Builds data/spelling-words.json (words only, never audio) from the clip file
// names in sabrina-aip/spellcheck. Needs `gh`. Run: node data/build-spelling-words.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const FOLDERS = { easy: 'levelOneNEW', medium: 'levelTwoNEW', hard: 'levelThreeNEW' }

// The source README's "Pronunciation goes very rogue" list.
const BAD_AUDIO = 'very ascension porcelain rosin reveille hat upon portcullus innovator pie vineyard concatenate javas thrasonical annual fribourg rubric retrodict expatiated hem hermeneutics wizard arsenic power expression longitude accordance gonzo toga epoch'

// Words that sound like another word.
const SOUND_ALIKES = `their there know new knew won sun son sea see right write rite wright weather whether which witch hear here
principal principle stationary stationery affect effect peace piece plain plane rain rein reign brake break flour flower meat meet
pair pear pare bear bare dear deer hair hare tail tale sail sale weak week wait weight way weigh waist waste role roll hole whole
mail male made maid steal steel cell sell cent scent sent serial cereal course coarse allowed aloud altar alter ate eight ball bawl
base bass berry bury blew blue board bored born borne buy bye chord cord complement compliment council counsel die dye fair fare
feat feet flea flee for four fore forth fourth foul fowl great grate groan grown heal heel heard herd him hymn hour our idle idol
knight night knot not lead led loan lone nose knows pail pale pain pane passed past patience patients pause paws poor pour pore
pray prey profit prophet read red reed road rode rowed root route sew sow sole soul some sum stair stare suite sweet threw through
throne thrown tide tied toe tow vain vein vane wear where ware wood would yoke yolk yore your aisle isle ail ale air heir bail bale
beach beech beat beet bread bred build billed capital capitol ceiling sealing site sight cite colonel kernel creak creek days daze
desert dessert dew due discreet discrete doe dough draft draught faint feint find fined flew flu flue foreword forward gait gate
gorilla guerrilla hall haul higher hire hoard horde hoarse horse knead need kneel lessen lesson links lynx main mane maize maze
manner manor marshal martial medal meddle metal mettle might mite miner minor missed mist moan mown muscle mussel naval navel none
nun oar ore overdo overdue peak peek pique peal peel pedal peddle peer pier plum plumb pole poll praise prays quarts quartz raise
rays raze wrap rap real reel ring wring seam seem sheer shear shoot chute slay sleigh soar sore stake steak straight strait suede
swayed symbol cymbal tacks tax team teem tear tier toad towed told tolled vial vile wail whale wade weighed warn worn wet whet wine
whine boulder bolder mince mints presence presents`

// In data/words.txt but not words.
const JUNK = 'deathin'

// Real words that data/words.txt is missing; anything else not in it is dropped.
const KEEP = `arborio barbie cidery eggcorn fashionista gotcha hijab pepita selfie shopaholic vlogging webisode
ancho astaxanthin beatboxing biscotti bizarro bonobo bruschetta capnometer carnitas churros edamame
eustress fibromyalgia flexitarian foosball freegan geocaching habanero hazmat kleptocrat labradoodle
macchiato mochi netiquette nubuck olingo parkour phishing planogram poblano sudoku tase terabyte
udon velociraptor wushu yuzu agnolotti becquerel bhangra bibimbap capoeira caveola coltan
coulrophobia darmstadtium digerati entomophagy farfalle flehmen foley hominin katsura krewe kufi
mizuna pappardelle pastitsio schefflera spirulina teppanyaki umami wakame yabbies`.split(/\s+/)

const dictionary = () => new Set([...readFileSync(new URL('./words.txt', import.meta.url), 'utf8').split(/\r?\n/), ...KEEP])

const SKIP = new Set(`${BAD_AUDIO} ${SOUND_ALIKES} ${JUNK}`.split(/\s+/))

// paths: repo file paths -> { easy, medium, hard }. A word stays in the first
// (easiest) level it appears in. Capitalised names fail the a-z test.
export function filterWords(paths, known = dictionary()) {
  const seen = new Set()
  const out = {}
  for (const [level, folder] of Object.entries(FOLDERS)) {
    const prefix = `assets/audio/${folder}/`
    out[level] = []
    for (const path of paths) {
      if (!path.startsWith(prefix) || !path.endsWith('.mp3')) continue
      const word = path.slice(prefix.length, -4)
      if (!/^[a-z]{3,}$/.test(word) || SKIP.has(word) || !known.has(word) || seen.has(word)) continue
      seen.add(word)
      out[level].push(word)
    }
    out[level].sort()
  }
  return out
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const json = execFileSync('gh', ['api', 'repos/sabrina-aip/spellcheck/git/trees/HEAD?recursive=1'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const tree = JSON.parse(json)
  if (tree.truncated) throw new Error('GitHub truncated the tree listing')
  const words = filterWords(tree.tree.map((t) => t.path))
  writeFileSync(fileURLToPath(new URL('./spelling-words.json', import.meta.url)), JSON.stringify(words) + '\n')
  console.log(Object.entries(words).map(([k, v]) => `${k} ${v.length}`).join(', '))
}
