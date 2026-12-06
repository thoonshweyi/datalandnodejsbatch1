import 'dotenv/config' // load .env
import {MongoClient} from "mongodb"
import bcrypt from "bcrypt";

// MongoDB Atlas URI
const dbName = process.env.DB_NAME;
const dbURL = process.env.MONGO_URI || "mongodb://127.0.0.1:27017";

const seedUserPassword = process.env.SEED_USER_PASSWORD;
const seedSource = "database-seeder";

function validateEnvironment(){
    if(!dbName){
        throw new Error("DB_NAME is missing in your .env file.");
    }

    if(!seedUserPassword || seedUserPassword.length < 8){
        throw new Error("SEED_USER_PASSWORD is missing in your .env file and must contain at least 8 characters");
    }
}

async function seedUsers(db, passwordHash, now){
    const usersCollection = db.collection('users');

    const users = [
        {
            seedKey: "sun-admin",
            username: "Demo Admin",
            email: "demoadmin@gmail.com",
            role: "admin"
        },
        {
            seedKey: "moon-user",
            username: "Demo User",
            email: "demouser@gmail.com",
            role: "user"
        },
    ];


    for(const user of users){
        await usersCollection.updateOne(
            {email: user.email},
            {
                $set:{ // Update (if exists)
                    username: user.username,
                    password: passwordHash,
                    role: user.role,
                    seedKey: user.seedKey,
                    seedSource,
                    updatedAt:now
                },
                $setOnInsert: {
                    createdAt: now
                } 
            },
            {upsert: true} // magic (exists Update, if not exist Create)

        )

    }

    const getUsers = await usersCollection.find({email:{$in: users.map(user=>user.email)}}).toArray();
    return Object.fromEntries(getUsers.map(user=>[user.seedKey,user]));

    // Array
    // [
    //     {id: OejectId(....),seedKey: "Demo Admin",username: "Demo Admin",....}
    //     {id: OejectId(....),seedKey: "Demo Admin",username: "Demo Admin",....}
    // ]

    // map()
    // [
    //     ["sun-admin",{id: OejectId(....),seedKey: "sun Admin",username: "Demo Admin",....}]
    //     ["moon-user",{id: OejectId(....),seedKey: "moon User",username: "Demo Admin",....}]
    // ]

    // Oeject.fromEntries change to key value object
    // {
    //     "sun-admin": {id: OejectId(....),seedKey: "Demo Admin",username: "Demo Admin",....}
    //     "moon-user": {id: OejectId(....),seedKey: "Demo Admin",username: "Demo Admin",....}
    // }
}

async function seedPosts(db, seededUsers, now){
    const postsCollection = db.collection('posts');
    const demoadmin = seededUsers['sun-admin'];

    const posts = [
        {
            seedKey: "mango-post",
            title: "Demo Post One",
            subtitle: "This is demo post one",
            slug: "demo-post-one",
            body: "Lorem Ipsum is simply dummy text of the printing and typesetting industry. Lorem Ipsum has been the industry's standard dummy text ever since"
        },
        {
            seedKey: "apple-post",
            title: "Demo Post Two",
            subtitle: "This is demo post two",
            slug: "demo-post-two",
            body: "Lorem Ipsum is simply dummy text of the printing and typesetting industry. Lorem Ipsum has been the industry's standard dummy text ever since"
        }
    ];


    for(const post of posts){
        await postsCollection.updateOne(
            {slug: post.slug},
            {
                $set:{ // Update (if exists)
                    ...post,
                    seedSource,
                    updatedAt:now,
                    userId: demoadmin._id,
                    autherName: demoadmin.username,
                    imageURL: null,
                    imageURLS: [],
                    updatedAt: now,
                },
                $setOnInsert: {
                    viewCount: 0,
                    likes: [],
                    dislikes: [],
                    bookmarks: [],
                    createdAt: now
                } 
            },
            {upsert: true} // magic (Update if exists, Create if not exists)

        )

    }

    const getPosts = await postsCollection.find({slug: {$in: posts.map(post=>post.slug)}}).toArray();
    return Object.fromEntries(getPosts.map(post=>[post.seedKey,post]));
}

async function seedComments(db, seededUsers, seededPosts, now){
    const commentsCollection = db.collection('comments');
    const demoadmin = seededUsers['sun-admin'];

    if(!demoadmin){
        throw new Error("The seeded student account could not be loaded.");
    }

    const comments = [
        {
            seedKey: "mango-comment-1",
            postKey: "mango-post",
            message: "Mangos are now in season."
        },
        {
            seedKey: "apple-comment-1",
            postKey: "apple-post",
            message: "Apples are out of season."
        },
    ];


    for(const comment of comments){
        const post = seededPosts[comment.postKey];

        if(!post){
            throw new Error(`Seeded post not found: ${comment.postKey}`);
        }
        await commentsCollection.updateOne(
            {seedKey: comment.seedKey},
            {
                $set: {
                    seedSource,
                    postId: post._id,
                    userId: demoadmin._id,
                    name: demoadmin.username,
                    message: comment.message,
                    updatedAt: now
                },
                $setOnInsert: {
                    createdAt: now
                }
            },
            {upsert: true}
        )
    }
}

async function seedAboutPage(db,now){
    await db.collection("pages").updateOne(
        {slug: "about"},
        {
            $set: {
                slug: "about",
                title: "About Our Node.js Class",
                body: "This is the default demo about page contents",
                imageurls: [],
                seedSource,
                updatedAt: now
            },
            $setOnInsert: {
                createdAt: now
            }
        },
        {upsert: true}
    )
}

async function printSeedSummary(db){

    const [users, posts, comments] = await Promise.all([
        db.collection("users").countDocuments({seedSource}),
        db.collection("posts").countDocuments({seedSource}),
        db.collection("comments").countDocuments({seedSource}),
    ]);

    console.log("Database seeding completed successfully");
    console.log(`Seeded users: ${users}`);
    console.log(`Seeded posts: ${posts}`);
    console.log(`Seeded comments: ${comments}`);
    console.log(`Demo emails: demoadmin@gmail.com, demouser@gmail.com`);
    console.log("This password is the SEED_USER_PASSWORD value from your .env file.");
}

async function main(){
    validateEnvironment();
    const client = new MongoClient(dbURL);

    try{
        await client.connect();

        const db = client.db(dbName);
        const passwordHash = await bcrypt.hash(seedUserPassword,10); // 10 does not mean password length, salt rounds or cost factor
        const now = new Date();
        
        const seededUsers = await seedUsers(db,passwordHash,now);
        const seededPosts = await seedPosts(db, seededUsers,now);
        
        await seedComments(db, seededUsers, seededPosts, now);
        await seedAboutPage(db,now);
        await printSeedSummary(db);
    }finally{
        await client.close();
    }
}

main().catch(error=>{
    console.error("Database seeding failed: ", error.message);
    process.exitCode = 1;
})


//  How to create seeder?

    // create folder as "projectname > scripts"
    // create file as "projectname > scripts > seed.js"


// Seeder Job
    // Create User 2 
    // Create Post = 2
    // Create Comments = 2
    // About Page = 1 content