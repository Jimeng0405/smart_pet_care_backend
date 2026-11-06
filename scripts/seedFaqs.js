// Adds the prepared PetBot FAQ answers (suggested-question chips).
// Usage: npm run db:seed-faqs   (after npm run db:init)
// Safe to run again : questions that already exist get their answer / species / order updated.
// Later the admin website can manage the faqs table instead.

require('dotenv').config();
const pool = require('../src/config/db');

// species null = shown for every pet , otherwise only when that species is picked (or no pet)
const FAQS = [
  {
    question: 'What food is suitable for my cat?',
    species: 'cat',
    answer: `Cats are carnivores, so I recommend a complete and balanced commercial cat food that lists meat or fish as the first ingredient.
- Kittens need kitten food, adults adult food, and older cats a senior formula.
- Wet food helps with water intake. Many owners mix wet and dry food.
- Avoid onions, garlic, chocolate, grapes, raw dough and cooked bones.
- Always keep fresh water available.
For the right portion and any special diet, I recommend asking your veterinarian.`,
  },
  {
    question: 'What food is suitable for my dog?',
    species: 'dog',
    answer: `I recommend a complete and balanced dog food that matches your dog's life stage (puppy, adult or senior) and size.
- Choose food with a named meat as the main ingredient.
- Follow the feeding guide on the package and adjust to keep a healthy body shape.
- Never give chocolate, grapes, raisins, onions, garlic, xylitol (sugar-free gum) or cooked bones.
- Keep fresh water available at all times.
Your veterinarian can advise on portions and special diets.`,
  },
  {
    question: 'How often should I groom my dog?',
    species: 'dog',
    answer: `It depends on the coat:
- Short coats: brush about once a week.
- Medium or long coats: brush a few times a week, ideally daily, to prevent tangles.
- Bath every 1 to 3 months, or when dirty, with a dog shampoo.
- Trim nails every 3 to 4 weeks, check ears weekly and brush teeth regularly.
A professional groomer can help with breeds that need haircuts.`,
  },
  {
    question: 'How often should I groom my cat?',
    species: 'cat',
    answer: `Most cats groom themselves well, but brushing still helps reduce hairballs.
- Short-haired cats: brush about once a week.
- Long-haired cats: brush daily or every other day.
- Baths are rarely needed unless your cat is very dirty.
- Trim nails every 2 to 3 weeks and check ears and teeth regularly.
If your cat suddenly stops grooming, I recommend a vet check.`,
  },
  {
    question: 'How can I care for a new kitten?',
    species: 'cat',
    answer: `Welcoming a kitten is exciting! Some recommendations:
- Prepare a quiet space with food, water, a litter box, a bed and toys.
- Feed kitten food several small meals a day.
- Book a vet visit soon for a health check, vaccinations, deworming and advice on neutering.
- Handle and play with your kitten gently every day to build trust.
- Kitten-proof your home: hide cables, small objects and toxic plants.`,
  },
  {
    question: 'How can I care for a new puppy?',
    species: 'dog',
    answer: `Some recommendations for a new puppy:
- Set up a safe area with a bed, water, chew toys and a crate if you use one.
- Feed puppy food several times a day and keep a routine.
- Start toilet training early: take your puppy out after meals, naps and play.
- Visit a vet for a health check, vaccinations and deworming.
- Begin gentle socialisation and basic training with rewards.`,
  },
  {
    question: 'How often should I take my pet to the vet?',
    species: null,
    answer: `I recommend a check-up at least once a year for adult pets, and every 6 months for senior pets.
Young puppies and kittens need several visits in their first months for vaccinations.
Please visit a vet sooner if your pet shows any change in eating, drinking, energy, toilet habits or behaviour.`,
  },
  {
    question: 'How much exercise does my dog need?',
    species: 'dog',
    answer: `Most adult dogs need at least 30 minutes to 2 hours of activity a day, depending on breed, age and health.
- Active breeds may need long walks, running or games of fetch.
- Puppies and senior dogs do better with shorter, gentler sessions.
- Mental exercise like puzzle toys and training also helps.
Ask your vet before starting intense exercise, especially for older dogs.`,
  },
  {
    question: 'How can I keep my pet cool in hot weather?',
    species: null,
    answer: `Some recommendations for hot days:
- Always provide fresh, cool water and shade.
- Walk dogs in the early morning or evening and avoid hot pavement.
- Never leave a pet in a parked car, even for a few minutes.
- A fan, cooling mat or cool room helps.
Heavy panting, drooling, weakness or vomiting can be heatstroke. Please contact a vet immediately if you see these signs.`,
  },
  {
    question: 'How do I litter train my cat?',
    species: 'cat',
    answer: `Most cats learn quickly. I recommend:
- Place the litter box in a quiet, easy-to-reach spot away from food and water.
- Have one box per cat plus one extra.
- Put your cat in the box after meals and naps.
- Scoop daily and clean the box weekly with mild soap.
- Never punish accidents, clean them with an enzyme cleaner instead.
If your cat suddenly avoids the box, a vet check is a good idea.`,
  },
  {
    question: 'How do I stop my dog from chewing things?',
    species: 'dog',
    answer: `Chewing is normal, especially for puppies. Some recommendations:
- Give plenty of safe chew toys and rotate them.
- Make sure your dog gets enough exercise and mental activity.
- Keep shoes, cables and other tempting items out of reach.
- When your dog chews the wrong thing, calmly swap it for a toy and praise them.
If the chewing is sudden or extreme, it may be stress, so a vet or trainer can help.`,
  },
  {
    question: 'How often should I bathe my pet?',
    species: null,
    answer: `It depends on the animal:
- Dogs: about every 1 to 3 months, or when dirty, with a pet shampoo.
- Cats: rarely, most keep themselves clean.
- Rabbits and small pets: usually should not be bathed, spot clean instead.
Bathing too often can dry the skin. Your vet or groomer can recommend what suits your pet.`,
  },
  {
    question: 'What vaccinations does my pet need?',
    species: null,
    answer: `Vaccinations depend on the species, age, lifestyle and where you live.
Dogs and cats usually get a set of core vaccines as puppies or kittens, followed by boosters.
I recommend asking your veterinarian for a vaccination schedule that fits your pet. You can save each vaccination as a reminder in this app.`,
  },
  {
    question: 'What should I do if my pet is not eating?',
    species: null,
    answer: `Loss of appetite can have many causes, so I recommend taking your pet to a veterinarian for a proper examination, especially if:
- It lasts more than a day (or any time for cats, rabbits and small pets).
- There is also vomiting, diarrhoea, tiredness or pain.
In the meantime, keep fresh water available and note any other changes to tell the vet.`,
  },
  {
    question: 'Which human foods are dangerous for pets?',
    species: null,
    answer: `Common foods that can be harmful include:
- Chocolate, coffee and caffeine
- Grapes and raisins
- Onions, garlic and chives
- Xylitol (in sugar-free gum and some peanut butter)
- Alcohol, raw dough and cooked bones
If your pet eats something toxic, please contact a vet or emergency animal clinic immediately.`,
  },
];

async function main() {
  for (let i = 0; i < FAQS.length; i++) {
    const f = FAQS[i];
    await pool.query(
      `INSERT INTO faqs (question, answer, species, sort_order)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (question) DO UPDATE
         SET answer = EXCLUDED.answer, species = EXCLUDED.species,
             sort_order = EXCLUDED.sort_order, is_active = TRUE, updated_at = NOW()`,
      [f.question, f.answer, f.species, i],
    );
  }
  console.log(`${FAQS.length} FAQs are ready`);
  await pool.end();
}

main().catch((err) => {
  console.error('Seeding FAQs failed:', err.message);
  process.exit(1);
});
